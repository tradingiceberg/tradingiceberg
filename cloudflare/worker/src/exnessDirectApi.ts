/**
 * Exness Direct Trader API v1 (24/7 Cloud Vault, Ed25519 Request Signing,
 * Access Point Host Discovery & Auto-Recovery, Instrument Precision, Market Data & Live Execution)
 * for TradingIceberg Cloud Edge Worker (Cloudflare Workers + D1).
 *
 * Official Specification: https://www.exness-api.com/ (OpenAPI 3.1.1 — Exness Trader API 1.0.2)
 *
 * Security & Performance:
 *  - Pure WebCrypto Ed25519 signing (`crypto.subtle`) with in-isolate non-extractable `CryptoKey`
 *    cache keyed by SHA-256 fingerprint (cuts per-request signing CPU >95% without caching raw keys).
 *  - Supports BOTH Exness Key Management 128-char hex keys AND unencrypted PKCS#8 PEM keys.
 *  - Encrypts credentials at rest in `user_broker_connections` (`broker_id = 'exness_direct_api'`)
 *    with per-user AES-256-GCM HKDF (`VAULT_MASTER_KEY`) and automatic key-rotation re-encryption.
 *  - Strict HTTPS Exness domain allowlist + `redirect: 'error'` (prevents SSRF & header leakage).
 *  - Automatic rate-limited Access Point re-discovery if Exness migrates an account's AP node.
 *  - Instrument conditions cache (`point_digits`, `exec_mode`) for compliant price precision and
 *    automatic live quote injection on `exec_mode = 'instant'` accounts.
 *  - In-flight quote deduplication, `429 Retry-After` cooldown protection, and bounded 2 MB reads.
 */

import { sha256Hex } from './auth';
import type { WorkerEnv } from './types';
import {
  decryptBrokerCredentialsDetailed,
  encryptBrokerCredentials,
  ensureUserBrokersSchema,
  maskBrokerLabel,
  type BrokerFetchLike,
} from './userBrokers';

export const EXNESS_DIRECT_BROKER_ID = 'exness_direct_api';
export type ExnessConnectionPurpose = 'data' | 'trading' | 'both';

const EXNESS_HTTP_TIMEOUT_MS = 12_000;
const EXNESS_MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MB bounded response cap
const EXNESS_USER_AGENT = 'TradingIceberg/1.0';
const EMPTY_SHA256_B64URL = '47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU';
const RFC8410_ED25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
  0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

const ALLOWED_EXNESS_HOST_SUFFIXES = [
  '.exness.com',
  '.exness-api.com',
  '.exness.io',
  '.exness.net',
  '.exness.global',
  '.exness.org',
  '.exness.asia',
  '.exness.tech',
  '.exmarkets.com',
  '.exnesscdn.com',
];

const SIGNING_KEY_CACHE_MAX = 64;
const INSTRUMENTS_CACHE_TTL_MS = 5 * 60_000;
const INSTRUMENTS_CACHE_MAX = 64;
const CONDITIONS_CACHE_TTL_MS = 5 * 60_000;
const CONDITIONS_CACHE_MAX = 128;
const QUOTE_CACHE_TTL_MS = 900;
const QUOTE_CACHE_MAX = 128;
const S1_QUIET_BACKOFF_MS = 15_000;
const AP_REDISCOVERY_COOLDOWN_MS = 60_000;
const DEFAULT_429_COOLDOWN_MS = 5_000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface ExnessDirectStoredCredentials {
  brokerId: typeof EXNESS_DIRECT_BROKER_ID;
  accountId: string;
  apiKey: string;
  privateKey: string;
  discoveryBaseUrl: string;
  accessPointUrl: string;
  connectionPurpose: ExnessConnectionPurpose;
  accountName: string | null;
  accountType: string | null;
  streamId: string | null;
  isDemo: boolean;
  currency: string;
  leverage: number;
  tradeMode: string;
  accountStatus: string;
  executionMode: string;
  maskedKey: string;
  savedAtMs: number;
}

export interface ExnessDirectAccountInfo {
  accountId: string;
  accountName: string;
  accountType: string;
  streamId: string;
  isDemo: boolean;
  currency: string;
  leverage: number;
  tradeMode: string;
  accountStatus: string;
  executionMode: string;
  balance: number;
  equity: number;
  usedMargin: number;
  freeMargin: number;
  marginLevel: number;
}

export interface ExnessDirectPosition {
  positionId: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  volume: number;
  initialVolume: number;
  openPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  sltpOrderId: string | null;
  commission: number;
  swap: number;
  marginRate: number;
  createTimeMs: number;
}

export interface ExnessDirectOrder {
  orderId: string;
  positionId: string | null;
  orderType: 'LIMIT' | 'STOP' | 'SLTP' | 'MARKET' | string;
  state: string;
  side: 'BUY' | 'SELL';
  symbol: string;
  price: number;
  volume: number;
  stopLoss: number | null;
  takeProfit: number | null;
  createTimeMs: number;
}

export interface ExnessDirectQuote {
  symbol: string;
  brokerSymbol: string;
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  volume: number;
  timeMs: number;
  digits?: number;
}

export interface ExnessDirectCandle {
  openTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isComplete: boolean;
}

export interface ExnessDirectStatusView {
  connected: boolean;
  verified: boolean;
  connectionPurpose: ExnessConnectionPurpose;
  accountId: string | null;
  accountName: string | null;
  accountType: string | null;
  isDemo: boolean;
  currency: string | null;
  leverage: number | null;
  tradeMode: string | null;
  accountStatus: string | null;
  executionMode: string | null;
  maskedKey: string | null;
  discoveryHost: string | null;
  accessPointHost: string | null;
  connectedAtMs: number | null;
  updatedAtMs: number | null;
}

interface ExnessInstrumentConditionsLite {
  instrument: string;
  pointDigits: number;
  execMode: string;
  volumeMin: number | null;
  volumeMax: number | null;
  volumeStep: number | null;
}

// Bounded in-isolate caches (zero raw private key strings stored)
const signingKeyCache = new Map<string, CryptoKey>();
const instrumentListCache = new Map<string, { instruments: string[]; expiresAtMs: number }>();
const instrumentConditionsCache = new Map<string, { cond: ExnessInstrumentConditionsLite; expiresAtMs: number }>();
const quoteMicroCache = new Map<string, { quote: ExnessDirectQuote; expiresAtMs: number }>();
const inFlightQuotes = new Map<
  string,
  Promise<{ status: number; body: { ok: boolean; quote?: ExnessDirectQuote; error?: string } }>
>();
const s1QuietUntilMap = new Map<string, number>();
const rateLimitCooldownMap = new Map<string, number>();
const apRediscoveryCooldownMap = new Map<string, number>();

export function clearExnessDirectCaches(userId?: string): void {
  if (!userId) {
    signingKeyCache.clear();
    instrumentListCache.clear();
    instrumentConditionsCache.clear();
    quoteMicroCache.clear();
    inFlightQuotes.clear();
    s1QuietUntilMap.clear();
    rateLimitCooldownMap.clear();
    apRediscoveryCooldownMap.clear();
    return;
  }
  const prefix = `${userId}::`;
  for (const map of [
    instrumentListCache,
    instrumentConditionsCache,
    quoteMicroCache,
    inFlightQuotes,
    s1QuietUntilMap,
    rateLimitCooldownMap,
    apRediscoveryCooldownMap,
  ]) {
    for (const k of Array.from(map.keys())) {
      if (k.startsWith(prefix)) map.delete(k);
    }
  }
}

export function normalizeExnessPurpose(raw: unknown): ExnessConnectionPurpose {
  if (raw === 'data' || raw === 'trading' || raw === 'both') return raw;
  return 'both';
}

function parseFinite(raw: unknown, fallback = 0): number {
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function parseOptionalPositive(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseIsoMs(raw: unknown): number {
  if (typeof raw !== 'string' || !raw.trim()) return 0;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
}

function inferDefaultDigits(symbol: string): number {
  const s = symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (/^(XAU|XAG|USOIL|UKOIL|WTI|BRENT|BTC|ETH|SOL|US30|NAS100|US500|SPX500|USTEC|GER40|DE40|UK100|JP225)/.test(s)) {
    return 2;
  }
  if (/JPYM?$/.test(s)) return 3;
  return 5;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const clean = b64.replace(/\s+/g, '');
  const bin = atob(clean);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function base64UrlToBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const norm = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (norm.length % 4)) % 4;
  return base64ToBytes(norm + '='.repeat(padLen));
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function boundedSet<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.size >= maxSize && !map.has(key)) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

/**
 * Reads an HTTP response body with a strict upper byte bound so unbounded upstream responses
 * can never exhaust Cloudflare Worker isolate memory.
 */
async function readBoundedResponseText(res: Response, maxBytes = EXNESS_MAX_RESPONSE_BYTES): Promise<string> {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const txt = await res.text();
    if (txt.length > maxBytes) {
      throw new Error('Upstream Exness response exceeded maximum safe payload size.');
    }
    return txt;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error('Upstream Exness response exceeded maximum safe payload size.');
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  if (chunks.length === 0) return '';
  if (chunks.length === 1) return decoder.decode(chunks[0]);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return decoder.decode(merged);
}

/**
 * Validates and normalizes an Exness API base URL (Gateway or Access Point).
 * Accepts bare hostnames like `gw.exness-api.com` (normalizing to `https://gw.exness-api.com`),
 * enforces HTTPS-only with no path/query/credentials, and strictly allowlists Exness domains
 * to prevent SSRF attacks.
 */
export function normalizeExnessBaseUrl(rawInput: string, label = 'Exness Gateway URL'): string {
  const trimmed = String(rawInput || '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error(`${label} is required (copy the Gateway hostname from Exness API Management -> DNS Hostnames).`);
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`${label} is not a valid HTTPS URL.`);
  }
  if (url.protocol !== 'https:') {
    throw new Error(`${label} must use HTTPS.`);
  }
  if (url.username || url.password || (url.pathname && url.pathname !== '/') || url.search || url.hash) {
    throw new Error(`${label} must be a bare HTTPS hostname without path, query, or credentials.`);
  }
  const host = url.hostname.toLowerCase();
  const isAllowed = ALLOWED_EXNESS_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
  if (!isAllowed) {
    throw new Error(
      `${label} must be an official Exness API domain (e.g. *.exness.com or *.exness-api.com). Copy it directly from Exness API Management -> DNS Hostnames.`,
    );
  }
  return url.origin;
}

export function validateExnessAccountId(raw: unknown): string {
  const clean = String(raw ?? '').trim();
  if (!/^[1-9][0-9]{0,19}$/.test(clean)) {
    throw new Error('Exness Account ID must be a positive numeric trading account ID (e.g. 152706877).');
  }
  try {
    if (BigInt(clean) > 18446744073709551615n) {
      throw new Error('Exness Account ID exceeds 64-bit unsigned integer range.');
    }
  } catch {
    throw new Error('Exness Account ID must be a valid unsigned 64-bit integer.');
  }
  return clean;
}

/**
 * Loads an Exness Ed25519 signing key into WebCrypto `CryptoKey`.
 * Supports:
 *  1. Exness-generated 128-character hex private key (32-byte seed + 32-byte public key)
 *  2. User-generated unencrypted PKCS#8 PEM (`-----BEGIN PRIVATE KEY-----`)
 */
export async function importExnessEd25519PrivateKey(
  rawPrivateKey: string,
  opts?: { verifyPublicHalf?: boolean },
): Promise<CryptoKey> {
  const input = String(rawPrivateKey || '').trim();
  if (!input) {
    throw new Error('Exness Private Key is required.');
  }

  const verifyPublicHalf = opts?.verifyPublicHalf ?? true;

  if (input.includes('-----BEGIN PRIVATE KEY-----')) {
    const body = input
      .replace(/-----BEGIN PRIVATE KEY-----/g, '')
      .replace(/-----END PRIVATE KEY-----/g, '')
      .replace(/\s+/g, '');
    if (!body) {
      throw new Error('Invalid PKCS#8 PEM private key.');
    }
    let der: Uint8Array<ArrayBuffer>;
    try {
      der = base64ToBytes(body);
    } catch {
      throw new Error('Invalid Base64 inside PKCS#8 PEM private key.');
    }
    try {
      return await crypto.subtle.importKey('pkcs8', der, { name: 'Ed25519' }, false, ['sign']);
    } catch {
      throw new Error('Could not load PKCS#8 PEM as an Ed25519 private key. Ensure it is an unencrypted Ed25519 key.');
    }
  }

  const hexClean = input.replace(/\s+/g, '');
  if (!/^[0-9a-fA-F]{128}$/.test(hexClean)) {
    throw new Error(
      'Invalid Exness Private Key format. Paste the 128-character hex private key from Exness Key Management or an unencrypted PKCS#8 PEM (-----BEGIN PRIVATE KEY-----).',
    );
  }

  const rawBytes = hexToBytes(hexClean);
  const seed = rawBytes.subarray(0, 32);
  const expectedPublic = rawBytes.subarray(32, 64);

  const pkcs8 = new Uint8Array(new ArrayBuffer(RFC8410_ED25519_PKCS8_PREFIX.length + 32));
  pkcs8.set(RFC8410_ED25519_PKCS8_PREFIX, 0);
  pkcs8.set(seed, RFC8410_ED25519_PKCS8_PREFIX.length);

  if (verifyPublicHalf) {
    let extractableKey: CryptoKey;
    try {
      extractableKey = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, true, ['sign']);
    } catch {
      throw new Error('Failed to import Ed25519 private key in WebCrypto runtime.');
    }
    try {
      const jwk = (await crypto.subtle.exportKey('jwk', extractableKey)) as JsonWebKey;
      if (typeof jwk.x === 'string' && jwk.x) {
        const derivedPublic = base64UrlToBytes(jwk.x);
        if (!bytesEqual(derivedPublic, expectedPublic)) {
          throw new Error(
            'Private key public half does not match its seed — check that the full 128-char hex key was copied.',
          );
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('public half')) {
        throw err;
      }
    }
  }

  return crypto.subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, false, ['sign']);
}

async function getCachedSigningKey(rawPrivateKey: string): Promise<CryptoKey> {
  const fingerprint = await sha256Hex(rawPrivateKey.trim());
  const cached = signingKeyCache.get(fingerprint);
  if (cached) return cached;
  const imported = await importExnessEd25519PrivateKey(rawPrivateKey, { verifyPublicHalf: false });
  boundedSet(signingKeyCache, fingerprint, imported, SIGNING_KEY_CACHE_MAX);
  return imported;
}

export function generateExnessIdempotencyKey(prefix = 'ti'): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const cleanPrefix = prefix.replace(/[^A-Za-z0-9._~-]/g, '').slice(0, 24) || 'ti';
  return `${cleanPrefix}_${Date.now().toString(36)}_${hex}`;
}

/**
 * Builds the 6 mandatory Exness `EXN-*` cryptographic signature headers + `User-Agent`.
 * Strictly follows Exness Trader API v1 signing protocol:
 *  - `EXN-DATA` = base64urlNoPad(UTF-8 JSON payload)
 *  - `EXN-SIGN` = base64urlNoPad(Ed25519(raw UTF-8 JSON payload bytes))
 *  - `EXN-IDEMPOTENCY-KEY` = "" on GET, non-empty 5..128 chars on POST/PATCH/DELETE
 */
export async function buildExnessSignedHeaders(params: {
  apiKey: string;
  privateKey: CryptoKey;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  pathWithQuery: string;
  bodyText?: string;
  idempotencyKey?: string;
  timestampMs?: number;
}): Promise<Record<string, string>> {
  const method = params.method.toUpperCase() as 'GET' | 'POST' | 'PATCH' | 'DELETE';
  const timestamp = params.timestampMs ?? Date.now();
  const idempotencyKey =
    method === 'GET'
      ? ''
      : (params.idempotencyKey || generateExnessIdempotencyKey('ti_op')).trim();

  if (method !== 'GET' && !/^[A-Za-z0-9._~-]{5,128}$/.test(idempotencyKey)) {
    throw new Error('Invalid Exness idempotency key.');
  }

  let bodyHash = EMPTY_SHA256_B64URL;
  if (params.bodyText && params.bodyText.length > 0) {
    const digest = await crypto.subtle.digest('SHA-256', encoder.encode(params.bodyText));
    bodyHash = bytesToBase64Url(new Uint8Array(digest));
  }

  const payloadObj = {
    api_key: params.apiKey,
    idempotency_key: idempotencyKey,
    timestamp,
    sign_version: 1,
    method,
    path: params.pathWithQuery,
    body_hash: bodyHash,
  };
  const payloadBytes = encoder.encode(JSON.stringify(payloadObj));
  const signatureBuf = await crypto.subtle.sign('Ed25519', params.privateKey, payloadBytes);

  const headers: Record<string, string> = {
    'User-Agent': EXNESS_USER_AGENT,
    'EXN-API-KEY': params.apiKey,
    'EXN-IDEMPOTENCY-KEY': idempotencyKey,
    'EXN-TIMESTAMP': String(timestamp),
    'EXN-SIGN-VERSION': '1',
    'EXN-DATA': bytesToBase64Url(payloadBytes),
    'EXN-SIGN': bytesToBase64Url(new Uint8Array(signatureBuf)),
  };
  if (params.bodyText && params.bodyText.length > 0) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

export function mapTimeframeToExness(rawTf: string): string | null {
  const tf = String(rawTf || '').trim();
  const map: Record<string, string> = {
    '1s': 'S1',
    '5s': 'S5',
    '15s': 'S15',
    '1m': 'M1',
    '3m': 'M3',
    '5m': 'M5',
    '10m': 'M10',
    '15m': 'M15',
    '30m': 'M30',
    '1h': 'H1',
    '2h': 'H2',
    '4h': 'H4',
    '1D': 'D1',
    '1d': 'D1',
    '1W': 'W1',
    '1w': 'W1',
    '1M': 'MN',
    S1: 'S1',
    S5: 'S5',
    S15: 'S15',
    M1: 'M1',
    M3: 'M3',
    M5: 'M5',
    M10: 'M10',
    M15: 'M15',
    M30: 'M30',
    H1: 'H1',
    H2: 'H2',
    H4: 'H4',
    D1: 'D1',
    W1: 'W1',
    MN: 'MN',
  };
  return map[tf] ?? null;
}

export function formatDecimalString(val: number, maxDecimals = 6): string {
  if (!Number.isFinite(val) || val <= 0) return '';
  const safeDigits = Math.max(0, Math.min(8, Math.floor(maxDecimals)));
  const fixed = val.toFixed(safeDigits);
  return fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
}

function formatExnessApiError(status: number, body: Record<string, unknown> | null, fallback: string): string {
  if (body) {
    if (body.cloudflare_error === true && Number(body.error_code) === 1010) {
      return 'Exness Cloudflare Error 1010 (request signature/client blocked). Check your API key and gateway host.';
    }
    const errMsg = typeof body.error_message === 'string' ? body.error_message : '';
    const desc = typeof body.description === 'string' ? body.description : '';
    const code = body.code !== undefined ? `[${body.code}] ` : '';
    if (errMsg && desc) return `${code}${errMsg}: ${desc}`;
    if (errMsg) return `${code}${errMsg}`;
    if (desc) return `${code}${desc}`;
  }
  return `${fallback} (HTTP ${status})`;
}

async function exnessSignedFetchJson<T>(params: {
  baseUrl: string;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  pathWithQuery: string;
  apiKey: string;
  privateKey: CryptoKey;
  body?: Record<string, unknown>;
  idempotencyKey?: string;
  rateLimitKey?: string;
  fetchFn?: BrokerFetchLike;
}): Promise<{
  ok: boolean;
  status: number;
  data: T | null;
  rawError: Record<string, unknown> | null;
  retryAfterSec?: number;
  error?: string;
}> {
  if (params.rateLimitKey) {
    const blockedUntil = rateLimitCooldownMap.get(params.rateLimitKey) ?? 0;
    if (blockedUntil > Date.now()) {
      const waitSec = Math.max(1, Math.ceil((blockedUntil - Date.now()) / 1000));
      return {
        ok: false,
        status: 429,
        data: null,
        rawError: { code: 3015, error_message: 'REQUEST_RATE_LIMIT' },
        retryAfterSec: waitSec,
        error: `Exness rate limit cooldown active (${waitSec}s remaining).`,
      };
    }
  }

  const fetchImpl = params.fetchFn ?? fetch;
  const bodyText = params.body ? JSON.stringify(params.body) : '';
  const headers = await buildExnessSignedHeaders({
    apiKey: params.apiKey,
    privateKey: params.privateKey,
    method: params.method,
    pathWithQuery: params.pathWithQuery,
    bodyText,
    idempotencyKey: params.idempotencyKey,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EXNESS_HTTP_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${params.baseUrl}${params.pathWithQuery}`, {
      method: params.method,
      headers,
      ...(bodyText ? { body: bodyText } : {}),
      redirect: 'error',
      signal: controller.signal,
    });
    const text = await readBoundedResponseText(res);
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    if (!res.ok) {
      const errObj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
      let retryAfterSec: number | undefined;
      if (res.status === 429 || errObj?.error_message === 'REQUEST_RATE_LIMIT') {
        const headerRa = Number(res.headers?.get?.('Retry-After') || 0);
        const bodyRa = Number(errObj?.retry_after || 0);
        const cooldownMs = Math.max(DEFAULT_429_COOLDOWN_MS, Math.min(60_000, (headerRa || bodyRa) * 1000));
        retryAfterSec = Math.ceil(cooldownMs / 1000);
        if (params.rateLimitKey) {
          boundedSet(rateLimitCooldownMap, params.rateLimitKey, Date.now() + cooldownMs, 128);
        }
      }
      return {
        ok: false,
        status: res.status,
        data: null,
        rawError: errObj,
        retryAfterSec,
        error: formatExnessApiError(res.status, errObj, 'Exness API request failed'),
      };
    }
    return {
      ok: true,
      status: res.status,
      data: (parsed as T) ?? null,
      rawError: null,
    };
  } catch (err) {
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? 'Exness API request timed out.'
        : err instanceof Error
          ? err.message
          : 'Exness API network error.';
    return { ok: false, status: 502, data: null, rawError: null, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

async function persistStoredExnessCreds(
  env: WorkerEnv,
  userId: string,
  creds: ExnessDirectStoredCredentials,
): Promise<void> {
  if (!env.DB) return;
  const nowMs = Date.now();
  const encrypted = await encryptBrokerCredentials(
    env,
    userId,
    creds as unknown as Record<string, unknown>,
    EXNESS_DIRECT_BROKER_ID,
  );
  await env.DB.prepare(
    `UPDATE user_broker_connections SET encrypted_payload = ?, updated_at_ms = ? WHERE user_id = ? AND broker_id = ?`,
  )
    .bind(encrypted, nowMs, userId, EXNESS_DIRECT_BROKER_ID)
    .run();
}

async function loadStoredExnessCreds(
  env: WorkerEnv,
  userId: string,
): Promise<{
  creds: ExnessDirectStoredCredentials;
  connectedAtMs: number;
  updatedAtMs: number;
} | null> {
  if (!env.DB || !userId) return null;
  await ensureUserBrokersSchema(env.DB);
  const row = await env.DB.prepare(
    `SELECT encrypted_payload, connected_at_ms, updated_at_ms
     FROM user_broker_connections
     WHERE user_id = ? AND broker_id = ? AND status = 'connected'
     LIMIT 1`,
  )
    .bind(userId, EXNESS_DIRECT_BROKER_ID)
    .first<{ encrypted_payload: string; connected_at_ms: number; updated_at_ms: number }>();

  if (!row?.encrypted_payload) return null;
  const dec = await decryptBrokerCredentialsDetailed(
    env,
    userId,
    row.encrypted_payload,
    EXNESS_DIRECT_BROKER_ID,
  );
  if (!dec.data) return null;
  const creds = dec.data as unknown as ExnessDirectStoredCredentials;
  if (!creds.accountId || !creds.apiKey || !creds.privateKey || !creds.accessPointUrl) {
    return null;
  }
  if (dec.needsReEncrypt) {
    await persistStoredExnessCreds(env, userId, creds).catch(() => {});
  }
  return {
    creds,
    connectedAtMs: Number(row.connected_at_ms || creds.savedAtMs || 0),
    updatedAtMs: Number(row.updated_at_ms || creds.savedAtMs || 0),
  };
}

/**
 * Rate-limited automatic Access Point re-discovery when an account's previously cached AP node
 * returns `404 ACCOUNT_NOT_FOUND` or `502/503` (e.g. Exness relocated the account to a new AP).
 */
async function tryRediscoverAccessPoint(
  env: WorkerEnv,
  userId: string,
  creds: ExnessDirectStoredCredentials,
  signingKey: CryptoKey,
  fetchFn?: BrokerFetchLike,
): Promise<string | null> {
  if (!creds.discoveryBaseUrl) return null;
  const cooldownKey = `${userId}::${creds.accountId}`;
  const nowMs = Date.now();
  if ((apRediscoveryCooldownMap.get(cooldownKey) ?? 0) > nowMs) {
    return null;
  }
  boundedSet(apRediscoveryCooldownMap, cooldownKey, nowMs + AP_REDISCOVERY_COOLDOWN_MS, 64);

  const discRes = await exnessSignedFetchJson<{ access_point?: string }>({
    baseUrl: creds.discoveryBaseUrl,
    method: 'GET',
    pathWithQuery: `/v1/trading/access-point?account_id=${creds.accountId}`,
    apiKey: creds.apiKey,
    privateKey: signingKey,
    fetchFn,
  });
  if (!discRes.ok || !discRes.data?.access_point) return null;

  let nextAp: string;
  try {
    nextAp = normalizeExnessBaseUrl(discRes.data.access_point, 'Exness Access Point');
  } catch {
    return null;
  }
  if (nextAp === creds.accessPointUrl) return null;

  creds.accessPointUrl = nextAp;
  creds.savedAtMs = nowMs;
  await persistStoredExnessCreds(env, userId, creds).catch(() => {});
  return nextAp;
}

/**
 * Executes a signed GET request against the account's Access Point with automatic single-retry
 * Access Point re-discovery if the AP node returns 404/502/503.
 */
async function exnessAccessPointGet<T>(params: {
  env: WorkerEnv;
  userId: string;
  creds: ExnessDirectStoredCredentials;
  signingKey: CryptoKey;
  pathWithQuery: string;
  fetchFn?: BrokerFetchLike;
}) {
  const rateKey = `${params.userId}::${params.creds.accountId}`;
  const first = await exnessSignedFetchJson<T>({
    baseUrl: params.creds.accessPointUrl,
    method: 'GET',
    pathWithQuery: params.pathWithQuery,
    apiKey: params.creds.apiKey,
    privateKey: params.signingKey,
    rateLimitKey: rateKey,
    fetchFn: params.fetchFn,
  });
  if (
    !first.ok &&
    (first.status === 502 ||
      first.status === 503 ||
      (first.status === 404 && first.rawError?.error_message === 'ACCOUNT_NOT_FOUND'))
  ) {
    const newAp = await tryRediscoverAccessPoint(
      params.env,
      params.userId,
      params.creds,
      params.signingKey,
      params.fetchFn,
    );
    if (newAp) {
      return exnessSignedFetchJson<T>({
        baseUrl: newAp,
        method: 'GET',
        pathWithQuery: params.pathWithQuery,
        apiKey: params.creds.apiKey,
        privateKey: params.signingKey,
        rateLimitKey: rateKey,
        fetchFn: params.fetchFn,
      });
    }
  }
  return first;
}

function buildStatusView(
  loaded: { creds: ExnessDirectStoredCredentials; connectedAtMs: number; updatedAtMs: number } | null,
): ExnessDirectStatusView {
  if (!loaded) {
    return {
      connected: false,
      verified: false,
      connectionPurpose: 'both',
      accountId: null,
      accountName: null,
      accountType: null,
      isDemo: false,
      currency: null,
      leverage: null,
      tradeMode: null,
      accountStatus: null,
      executionMode: null,
      maskedKey: null,
      discoveryHost: null,
      accessPointHost: null,
      connectedAtMs: null,
      updatedAtMs: null,
    };
  }
  const { creds, connectedAtMs, updatedAtMs } = loaded;
  let discoveryHost: string | null = null;
  let accessPointHost: string | null = null;
  try {
    discoveryHost = new URL(creds.discoveryBaseUrl).host;
  } catch {
    discoveryHost = creds.discoveryBaseUrl;
  }
  try {
    accessPointHost = new URL(creds.accessPointUrl).host;
  } catch {
    accessPointHost = creds.accessPointUrl;
  }
  return {
    connected: true,
    verified: true,
    connectionPurpose: normalizeExnessPurpose(creds.connectionPurpose),
    accountId: creds.accountId,
    accountName: creds.accountName,
    accountType: creds.accountType,
    isDemo: Boolean(creds.isDemo),
    currency: creds.currency || 'USD',
    leverage: creds.leverage || 100,
    tradeMode: creds.tradeMode || 'enabled',
    accountStatus: creds.accountStatus || 'active',
    executionMode: creds.executionMode || 'market',
    maskedKey: creds.maskedKey || maskBrokerLabel(creds.apiKey),
    discoveryHost,
    accessPointHost,
    connectedAtMs: connectedAtMs || null,
    updatedAtMs: updatedAtMs || null,
  };
}

export async function getExnessDirectStatus(
  env: WorkerEnv,
  userId: string,
): Promise<ExnessDirectStatusView> {
  try {
    const loaded = await loadStoredExnessCreds(env, userId);
    return buildStatusView(loaded);
  } catch {
    return buildStatusView(null);
  }
}

export async function connectExnessDirectApi(
  env: WorkerEnv,
  userId: string,
  input: {
    accountId: string;
    apiKey: string;
    privateKey: string;
    discoveryBaseUrl: string;
    connectionPurpose?: ExnessConnectionPurpose;
  },
  fetchFn?: BrokerFetchLike,
): Promise<{
  status: number;
  body: {
    ok: boolean;
    status?: ExnessDirectStatusView;
    instrumentsCount?: number;
    message?: string;
    error?: string;
  };
}> {
  if (!env.DB) {
    return { status: 500, body: { ok: false, error: 'Database unavailable.' } };
  }

  let accountId: string;
  let apiKey: string;
  let discoveryBaseUrl: string;
  let signingKey: CryptoKey;
  try {
    accountId = validateExnessAccountId(input.accountId);
    apiKey = String(input.apiKey || '').trim();
    if (!apiKey || apiKey.length < 8) {
      throw new Error('Exness API Key (EXN-API-KEY) is required.');
    }
    discoveryBaseUrl = normalizeExnessBaseUrl(input.discoveryBaseUrl, 'Exness Gateway Hostname');
    // Strict public-half verification on initial connect
    signingKey = await importExnessEd25519PrivateKey(input.privateKey, { verifyPublicHalf: true });
  } catch (err) {
    return {
      status: 400,
      body: { ok: false, error: err instanceof Error ? err.message : 'Invalid Exness API credentials.' },
    };
  }

  // Step 1: Discover the account's dedicated Access Point via Gateway host
  const discoveryRes = await exnessSignedFetchJson<{ access_point?: string; account_id?: string }>({
    baseUrl: discoveryBaseUrl,
    method: 'GET',
    pathWithQuery: `/v1/trading/access-point?account_id=${accountId}`,
    apiKey,
    privateKey: signingKey,
    fetchFn,
  });

  if (!discoveryRes.ok || !discoveryRes.data?.access_point) {
    return {
      status: discoveryRes.status >= 400 && discoveryRes.status < 500 ? discoveryRes.status : 502,
      body: {
        ok: false,
        error:
          discoveryRes.error ||
          'Exness Host Discovery failed — verify your Gateway Hostname, API Key, Private Key, and Account ID.',
      },
    };
  }

  let accessPointUrl: string;
  try {
    accessPointUrl = normalizeExnessBaseUrl(discoveryRes.data.access_point, 'Exness Access Point');
  } catch (err) {
    return {
      status: 502,
      body: {
        ok: false,
        error: err instanceof Error ? err.message : 'Invalid Access Point returned by Exness discovery.',
      },
    };
  }

  // Step 2: Verify live account details directly against the discovered Access Point
  const accountRes = await exnessSignedFetchJson<{
    account_id?: string;
    stream_id?: string;
    account_type?: string;
    account_name?: string;
    is_demo?: boolean;
    settings?: {
      currency?: string;
      leverage?: string;
      trade_mode?: string;
      account_status?: string;
      execution_mode?: string;
    };
  }>({
    baseUrl: accessPointUrl,
    method: 'GET',
    pathWithQuery: `/v1/configuration/accounts/${accountId}/account`,
    apiKey,
    privateKey: signingKey,
    fetchFn,
  });

  if (!accountRes.ok || !accountRes.data) {
    return {
      status: accountRes.status >= 400 && accountRes.status < 500 ? accountRes.status : 502,
      body: {
        ok: false,
        error: accountRes.error || 'Could not verify Exness account configuration on Access Point.',
      },
    };
  }

  // Step 3: Warm instruments cache (non-fatal)
  let instrumentsCount = 0;
  const instRes = await exnessSignedFetchJson<{ instruments?: string[] }>({
    baseUrl: accessPointUrl,
    method: 'GET',
    pathWithQuery: `/v1/configuration/accounts/${accountId}/instruments?tradable_only=true`,
    apiKey,
    privateKey: signingKey,
    fetchFn,
  });
  if (instRes.ok && Array.isArray(instRes.data?.instruments)) {
    instrumentsCount = instRes.data.instruments.length;
    cacheInstrumentsList(userId, accountId, instRes.data.instruments);
  }

  const nowMs = Date.now();
  const purpose = normalizeExnessPurpose(input.connectionPurpose);
  const maskedKey = maskBrokerLabel(apiKey);
  const acct = accountRes.data;
  const creds: ExnessDirectStoredCredentials = {
    brokerId: EXNESS_DIRECT_BROKER_ID,
    accountId,
    apiKey,
    privateKey: String(input.privateKey || '').trim(),
    discoveryBaseUrl,
    accessPointUrl,
    connectionPurpose: purpose,
    accountName: typeof acct.account_name === 'string' ? acct.account_name : null,
    accountType: typeof acct.account_type === 'string' ? acct.account_type : null,
    streamId: typeof acct.stream_id === 'string' ? acct.stream_id : null,
    isDemo: Boolean(acct.is_demo),
    currency: String(acct.settings?.currency || 'USD').toUpperCase(),
    leverage: Math.max(1, Math.round(parseFinite(acct.settings?.leverage, 100))),
    tradeMode: String(acct.settings?.trade_mode || 'enabled'),
    accountStatus: String(acct.settings?.account_status || 'active'),
    executionMode: String(acct.settings?.execution_mode || 'market'),
    maskedKey,
    savedAtMs: nowMs,
  };

  await ensureUserBrokersSchema(env.DB);
  const encrypted = await encryptBrokerCredentials(
    env,
    userId,
    creds as unknown as Record<string, unknown>,
    EXNESS_DIRECT_BROKER_ID,
  );

  await env.DB.prepare(
    `INSERT INTO user_broker_connections (
       user_id, broker_id, status, is_primary, verified, connect_mode, client_label,
       encrypted_payload, connected_at_ms, updated_at_ms
     ) VALUES (?, ?, 'connected', 0, 1, 'exness_direct_api', ?, ?, ?, ?)
     ON CONFLICT(user_id, broker_id) DO UPDATE SET
       status = 'connected',
       verified = 1,
       connect_mode = 'exness_direct_api',
       client_label = excluded.client_label,
       encrypted_payload = excluded.encrypted_payload,
       updated_at_ms = excluded.updated_at_ms`,
  )
    .bind(userId, EXNESS_DIRECT_BROKER_ID, `#${accountId} (${creds.isDemo ? 'Demo' : 'Live'})`, encrypted, nowMs, nowMs)
    .run();

  // Warm signing key cache with validated key
  const keyFp = await sha256Hex(creds.privateKey);
  boundedSet(signingKeyCache, keyFp, signingKey, SIGNING_KEY_CACHE_MAX);

  const statusView = buildStatusView({ creds, connectedAtMs: nowMs, updatedAtMs: nowMs });
  return {
    status: 200,
    body: {
      ok: true,
      status: statusView,
      instrumentsCount,
      message: `Exness Direct API connected (#${accountId} · ${creds.accountType || 'Exness'} · ${creds.isDemo ? 'DEMO' : 'LIVE'} · 24/7 Cloud).`,
    },
  };
}

export async function updateExnessDirectPurpose(
  env: WorkerEnv,
  userId: string,
  purposeRaw: unknown,
): Promise<{ status: number; body: { ok: boolean; status?: ExnessDirectStatusView; error?: string } }> {
  if (!env.DB) return { status: 500, body: { ok: false, error: 'Database unavailable.' } };
  const loaded = await loadStoredExnessCreds(env, userId);
  if (!loaded) {
    return { status: 404, body: { ok: false, error: 'Exness Direct API is not connected.' } };
  }
  const purpose = normalizeExnessPurpose(purposeRaw);
  const nowMs = Date.now();
  const nextCreds: ExnessDirectStoredCredentials = {
    ...loaded.creds,
    connectionPurpose: purpose,
    savedAtMs: nowMs,
  };
  await persistStoredExnessCreds(env, userId, nextCreds);

  return {
    status: 200,
    body: {
      ok: true,
      status: buildStatusView({ creds: nextCreds, connectedAtMs: loaded.connectedAtMs, updatedAtMs: nowMs }),
    },
  };
}

export async function disconnectExnessDirectApi(
  env: WorkerEnv,
  userId: string,
): Promise<{ status: number; body: { ok: boolean; message?: string; error?: string } }> {
  if (!env.DB) return { status: 500, body: { ok: false, error: 'Database unavailable.' } };
  await ensureUserBrokersSchema(env.DB);
  await env.DB.prepare(
    `DELETE FROM user_broker_connections WHERE user_id = ? AND broker_id = ?`,
  )
    .bind(userId, EXNESS_DIRECT_BROKER_ID)
    .run();
  clearExnessDirectCaches(userId);
  return {
    status: 200,
    body: { ok: true, message: 'Exness Direct API disconnected and encrypted keys wiped.' },
  };
}

function cacheInstrumentsList(userId: string, accountId: string, instruments: string[]): void {
  const key = `${userId}::${accountId}`;
  boundedSet(
    instrumentListCache,
    key,
    { instruments, expiresAtMs: Date.now() + INSTRUMENTS_CACHE_TTL_MS },
    INSTRUMENTS_CACHE_MAX,
  );
}

async function getAccountInstruments(
  env: WorkerEnv,
  userId: string,
  creds: ExnessDirectStoredCredentials,
  signingKey: CryptoKey,
  fetchFn?: BrokerFetchLike,
): Promise<string[]> {
  const key = `${userId}::${creds.accountId}`;
  const cached = instrumentListCache.get(key);
  if (cached && cached.expiresAtMs > Date.now()) {
    return cached.instruments;
  }
  const res = await exnessAccessPointGet<{ instruments?: string[] }>({
    env,
    userId,
    creds,
    signingKey,
    pathWithQuery: `/v1/configuration/accounts/${creds.accountId}/instruments?tradable_only=true`,
    fetchFn,
  });
  if (res.ok && Array.isArray(res.data?.instruments)) {
    cacheInstrumentsList(userId, creds.accountId, res.data.instruments);
    return res.data.instruments;
  }
  return [];
}

async function getInstrumentConditions(
  env: WorkerEnv,
  userId: string,
  creds: ExnessDirectStoredCredentials,
  signingKey: CryptoKey,
  brokerSymbol: string,
  fetchFn?: BrokerFetchLike,
): Promise<ExnessInstrumentConditionsLite> {
  const key = `${userId}::${creds.accountId}::${brokerSymbol}`;
  const cached = instrumentConditionsCache.get(key);
  if (cached && cached.expiresAtMs > Date.now()) {
    return cached.cond;
  }

  const fallback: ExnessInstrumentConditionsLite = {
    instrument: brokerSymbol,
    pointDigits: inferDefaultDigits(brokerSymbol),
    execMode: creds.executionMode || 'market',
    volumeMin: null,
    volumeMax: null,
    volumeStep: null,
  };

  const res = await exnessAccessPointGet<{
    instrument?: string;
    point_digits?: number;
    exec_mode?: string;
    volume_min?: string | null;
    volume_max?: string | null;
    volume_step?: string | null;
  }>({
    env,
    userId,
    creds,
    signingKey,
    pathWithQuery: `/v1/configuration/accounts/${creds.accountId}/instruments/${encodeURIComponent(brokerSymbol)}/conditions`,
    fetchFn,
  });

  if (res.ok && res.data) {
    const cond: ExnessInstrumentConditionsLite = {
      instrument: brokerSymbol,
      pointDigits:
        typeof res.data.point_digits === 'number' && Number.isFinite(res.data.point_digits) && res.data.point_digits >= 0
          ? Math.min(8, Math.floor(res.data.point_digits))
          : fallback.pointDigits,
      execMode: String(res.data.exec_mode || fallback.execMode).toLowerCase(),
      volumeMin: parseOptionalPositive(res.data.volume_min),
      volumeMax: parseOptionalPositive(res.data.volume_max),
      volumeStep: parseOptionalPositive(res.data.volume_step),
    };
    boundedSet(
      instrumentConditionsCache,
      key,
      { cond, expiresAtMs: Date.now() + CONDITIONS_CACHE_TTL_MS },
      CONDITIONS_CACHE_MAX,
    );
    return cond;
  }

  // Cache fallback briefly (30s) so repeated calls do not spam conditions endpoint when unavailable
  boundedSet(instrumentConditionsCache, key, { cond: fallback, expiresAtMs: Date.now() + 30_000 }, CONDITIONS_CACHE_MAX);
  return fallback;
}

/**
 * Resolves a chart/UI symbol (e.g. `EXNESS:FOREX:XAUUSD` or `XAUUSD`) against the user's
 * Exness account instrument list (matching broker-suffixed variants like `XAUUSDm`, `XAUUSDc`, `XAUUSDz`).
 */
export function matchExnessInstrumentName(rawSymbol: string, available: readonly string[]): string {
  const clean = String(rawSymbol || '')
    .trim()
    .replace(/^[A-Za-z0-9_-]+:/, '')
    .replace(/^(FOREX|CRYPTO|METALS|INDICES):/i, '')
    .replace(/[^A-Za-z0-9._-]/g, '');
  if (!clean) return '';
  if (available.length === 0) return clean.toUpperCase();

  const upper = clean.toUpperCase();
  const exact = available.find((s) => s === clean || s.toUpperCase() === upper);
  if (exact) return exact;

  for (const suffix of ['m', 'c', 'z', 'M', 'C', 'Z', '.m', '.pro']) {
    const suffixed = available.find((s) => s.toUpperCase() === `${upper}${suffix.toUpperCase()}`);
    if (suffixed) return suffixed;
  }

  const alphaNum = upper.replace(/[^A-Z0-9]/g, '');
  const fuzzy = available.find((s) => {
    const norm = s.toUpperCase().replace(/[^A-Z0-9]/g, '');
    return norm === alphaNum || norm === `${alphaNum}M` || norm === `${alphaNum}C` || norm === `${alphaNum}Z`;
  });
  return fuzzy || clean.toUpperCase();
}

export async function fetchExnessDirectInstruments(
  env: WorkerEnv,
  userId: string,
  fetchFn?: BrokerFetchLike,
): Promise<{ status: number; body: { ok: boolean; instruments: string[]; error?: string } }> {
  const loaded = await loadStoredExnessCreds(env, userId);
  if (!loaded) {
    return { status: 404, body: { ok: false, instruments: [], error: 'Exness Direct API is not connected.' } };
  }
  const signingKey = await getCachedSigningKey(loaded.creds.privateKey);
  const instruments = await getAccountInstruments(env, userId, loaded.creds, signingKey, fetchFn);
  return { status: 200, body: { ok: true, instruments } };
}

export async function fetchExnessDirectSnapshot(
  env: WorkerEnv,
  userId: string,
  fetchFn?: BrokerFetchLike,
): Promise<{
  status: number;
  body: {
    ok: boolean;
    account: ExnessDirectAccountInfo | null;
    positions: ExnessDirectPosition[];
    orders: ExnessDirectOrder[];
    error?: string;
  };
}> {
  const loaded = await loadStoredExnessCreds(env, userId);
  if (!loaded) {
    return {
      status: 404,
      body: { ok: false, account: null, positions: [], orders: [], error: 'Exness Direct API is not connected.' },
    };
  }
  const { creds } = loaded;
  const signingKey = await getCachedSigningKey(creds.privateKey);

  const snapRes = await exnessAccessPointGet<{
    orders?: Array<{
      order_id?: string;
      position_id?: string;
      order_type?: string;
      state?: string;
      direction?: string;
      instrument?: string;
      price?: string;
      volume?: string;
      stop_loss_price?: string | null;
      take_profit_price?: string | null;
      create_time?: string;
    }>;
    positions?: Array<{
      position_id?: string;
      direction?: string;
      instrument?: string;
      initial_volume?: string;
      volume?: string;
      open_price?: string;
      state?: string;
      margin_rate?: string;
      commission?: string;
      swap?: string;
      create_time?: string;
    }>;
    account_state?: {
      balance?: string;
      equity?: string;
      used_margin?: string;
    };
  }>({
    env,
    userId,
    creds,
    signingKey,
    pathWithQuery: `/v1/trading/accounts/${creds.accountId}/snapshot`,
    fetchFn,
  });

  if (!snapRes.ok || !snapRes.data) {
    return {
      status: snapRes.status >= 400 && snapRes.status < 500 ? snapRes.status : 502,
      body: {
        ok: false,
        account: null,
        positions: [],
        orders: [],
        error: snapRes.error || 'Could not load Exness trading state snapshot.',
      },
    };
  }

  const rawOrders = Array.isArray(snapRes.data.orders) ? snapRes.data.orders : [];
  const rawPositions = Array.isArray(snapRes.data.positions) ? snapRes.data.positions : [];
  const state = snapRes.data.account_state;

  const sltpByPositionId = new Map<
    string,
    { orderId: string; stopLoss: number | null; takeProfit: number | null }
  >();

  const pendingOrders: ExnessDirectOrder[] = [];
  for (const ord of rawOrders) {
    const typeLower = String(ord.order_type || '').toLowerCase();
    const orderId = String(ord.order_id || '');
    const posId = ord.position_id ? String(ord.position_id) : null;
    const sl = parseOptionalPositive(ord.stop_loss_price);
    const tp = parseOptionalPositive(ord.take_profit_price);

    if (typeLower === 'sltp' && posId) {
      sltpByPositionId.set(posId, { orderId, stopLoss: sl, takeProfit: tp });
      continue;
    }

    pendingOrders.push({
      orderId,
      positionId: posId,
      orderType: typeLower.toUpperCase() || 'LIMIT',
      state: String(ord.state || 'placed'),
      side: String(ord.direction || 'buy').toLowerCase() === 'sell' ? 'SELL' : 'BUY',
      symbol: String(ord.instrument || ''),
      price: parseFinite(ord.price, 0),
      volume: parseFinite(ord.volume, 0),
      stopLoss: sl,
      takeProfit: tp,
      createTimeMs: parseIsoMs(ord.create_time),
    });
  }

  const positions: ExnessDirectPosition[] = rawPositions
    .filter((p) => String(p.state || 'open').toLowerCase() !== 'closed')
    .map((p) => {
      const pid = String(p.position_id || '');
      const linkedSltp = sltpByPositionId.get(pid);
      return {
        positionId: pid,
        symbol: String(p.instrument || ''),
        side: String(p.direction || 'buy').toLowerCase() === 'sell' ? 'SELL' : 'BUY',
        volume: parseFinite(p.volume, 0),
        initialVolume: parseFinite(p.initial_volume ?? p.volume, 0),
        openPrice: parseFinite(p.open_price, 0),
        stopLoss: linkedSltp?.stopLoss ?? null,
        takeProfit: linkedSltp?.takeProfit ?? null,
        sltpOrderId: linkedSltp?.orderId ?? null,
        commission: parseFinite(p.commission, 0),
        swap: parseFinite(p.swap, 0),
        marginRate: parseFinite(p.margin_rate, 0),
        createTimeMs: parseIsoMs(p.create_time),
      };
    });

  const balance = parseFinite(state?.balance, 0);
  const equity = parseFinite(state?.equity, balance);
  const usedMargin = parseFinite(state?.used_margin, 0);
  const freeMargin = equity - usedMargin;
  const marginLevel = usedMargin > 0 ? (equity / usedMargin) * 100 : 0;

  const account: ExnessDirectAccountInfo = {
    accountId: creds.accountId,
    accountName: creds.accountName || `Exness #${creds.accountId}`,
    accountType: creds.accountType || 'Exness',
    streamId: creds.streamId || '',
    isDemo: creds.isDemo,
    currency: creds.currency || 'USD',
    leverage: creds.leverage || 100,
    tradeMode: creds.tradeMode || 'enabled',
    accountStatus: creds.accountStatus || 'active',
    executionMode: creds.executionMode || 'market',
    balance,
    equity,
    usedMargin,
    freeMargin,
    marginLevel,
  };

  return { status: 200, body: { ok: true, account, positions, orders: pendingOrders } };
}

export async function fetchExnessDirectCandles(
  env: WorkerEnv,
  userId: string,
  params: {
    symbol: string;
    timeframe?: string;
    limit?: number;
    endTimeMs?: number;
  },
  fetchFn?: BrokerFetchLike,
): Promise<{
  status: number;
  body: {
    ok: boolean;
    symbol?: string;
    brokerSymbol?: string;
    digits?: number;
    candles: ExnessDirectCandle[];
    error?: string;
  };
}> {
  const loaded = await loadStoredExnessCreds(env, userId);
  if (!loaded) {
    return { status: 404, body: { ok: false, candles: [], error: 'Exness Direct API is not connected.' } };
  }
  const { creds } = loaded;
  if (creds.connectionPurpose === 'trading') {
    return {
      status: 403,
      body: { ok: false, candles: [], error: 'Exness Direct API is set to Live Trading Only mode.' },
    };
  }

  const exnTf = mapTimeframeToExness(params.timeframe || '15m');
  if (!exnTf) {
    return { status: 400, body: { ok: false, candles: [], error: `Unsupported Exness timeframe: ${params.timeframe}` } };
  }

  const signingKey = await getCachedSigningKey(creds.privateKey);
  const available = await getAccountInstruments(env, userId, creds, signingKey, fetchFn);
  const brokerSymbol = matchExnessInstrumentName(params.symbol, available);
  if (!brokerSymbol) {
    return { status: 400, body: { ok: false, candles: [], error: 'Symbol is required.' } };
  }

  const safeLimit = Math.max(1, Math.min(500, Math.round(Number(params.limit) || 300)));
  const anchorMs =
    typeof params.endTimeMs === 'number' && Number.isFinite(params.endTimeMs) && params.endTimeMs > 0
      ? Math.floor(params.endTimeMs)
      : Date.now();
  const fromIso = new Date(anchorMs).toISOString();

  const buildPath = (countVal: number) =>
    `/v1/market-data/accounts/${creds.accountId}/candles?instrument=${encodeURIComponent(brokerSymbol)}&price_type=bid&timeframe=${encodeURIComponent(exnTf)}&from=${encodeURIComponent(fromIso)}&count=${-countVal}`;

  let res = await exnessAccessPointGet<{
    candles?: Array<{
      time?: string;
      open?: number;
      high?: number;
      low?: number;
      close?: number;
      volume?: number;
    }>;
  }>({
    env,
    userId,
    creds,
    signingKey,
    pathWithQuery: buildPath(safeLimit),
    fetchFn,
  });

  if (!res.ok && res.rawError?.error_message === 'REQUEST_INVALID_COUNT' && safeLimit > 200) {
    res = await exnessAccessPointGet({
      env,
      userId,
      creds,
      signingKey,
      pathWithQuery: buildPath(200),
      fetchFn,
    });
  }

  if (!res.ok || !res.data) {
    return {
      status: res.status >= 400 && res.status < 500 ? res.status : 502,
      body: { ok: false, candles: [], error: res.error || 'Could not load Exness historical candles.' },
    };
  }

  const rawList = Array.isArray(res.data.candles) ? res.data.candles : [];
  const candles: ExnessDirectCandle[] = [];
  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    const openTimeMs = parseIsoMs(item.time);
    const open = parseFinite(item.open, NaN);
    const high = parseFinite(item.high, NaN);
    const low = parseFinite(item.low, NaN);
    const close = parseFinite(item.close, NaN);
    if (!openTimeMs || !Number.isFinite(open) || !Number.isFinite(close)) continue;
    candles.push({
      openTimeMs,
      open,
      high: Number.isFinite(high) ? high : Math.max(open, close),
      low: Number.isFinite(low) ? low : Math.min(open, close),
      close,
      volume: Math.max(0, parseFinite(item.volume, 0)),
      isComplete: i < rawList.length - 1,
    });
  }

  const condCached = instrumentConditionsCache.get(`${userId}::${creds.accountId}::${brokerSymbol}`);
  const digits = condCached?.cond.pointDigits ?? inferDefaultDigits(brokerSymbol);

  return {
    status: 200,
    body: {
      ok: true,
      symbol: params.symbol.toUpperCase(),
      brokerSymbol,
      digits,
      candles,
    },
  };
}

export async function fetchExnessDirectQuote(
  env: WorkerEnv,
  userId: string,
  symbol: string,
  fetchFn?: BrokerFetchLike,
): Promise<{
  status: number;
  body: { ok: boolean; quote?: ExnessDirectQuote; error?: string };
}> {
  const loaded = await loadStoredExnessCreds(env, userId);
  if (!loaded) {
    return { status: 404, body: { ok: false, error: 'Exness Direct API is not connected.' } };
  }
  const { creds } = loaded;
  if (creds.connectionPurpose === 'trading') {
    return { status: 403, body: { ok: false, error: 'Exness Direct API is set to Live Trading Only mode.' } };
  }

  const symKey = symbol.trim().toUpperCase();
  const cacheKey = `${userId}::${creds.accountId}::${symKey}`;
  const cached = quoteMicroCache.get(cacheKey);
  if (cached && cached.expiresAtMs > Date.now()) {
    return { status: 200, body: { ok: true, quote: cached.quote } };
  }

  // Deduplicate concurrent quote requests for the same account+symbol
  const existingInFlight = inFlightQuotes.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const task = (async (): Promise<{ status: number; body: { ok: boolean; quote?: ExnessDirectQuote; error?: string } }> => {
    const signingKey = await getCachedSigningKey(creds.privateKey);
    const available = await getAccountInstruments(env, userId, creds, signingKey, fetchFn);
    const brokerSymbol = matchExnessInstrumentName(symbol, available);
    if (!brokerSymbol) {
      return { status: 400, body: { ok: false, error: 'Symbol is required.' } };
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    type BidAskCandle = {
      time?: string;
      bid?: { close?: number };
      ask?: { close?: number };
      close?: number;
      volume?: number;
    };

    // During quiet windows (where S1 recently returned empty), query M1 directly in 1 single request
    const s1QuietUntil = s1QuietUntilMap.get(cacheKey) ?? 0;
    const timeframesToTry: Array<'S1' | 'M1'> = s1QuietUntil > nowMs ? ['M1'] : ['S1', 'M1'];

    let candle: BidAskCandle | null = null;
    for (const tf of timeframesToTry) {
      const res = await exnessAccessPointGet<{ candles?: BidAskCandle[] }>({
        env,
        userId,
        creds,
        signingKey,
        pathWithQuery: `/v1/market-data/accounts/${creds.accountId}/candles?instrument=${encodeURIComponent(brokerSymbol)}&price_type=both&timeframe=${tf}&from=${encodeURIComponent(nowIso)}&count=-1`,
        fetchFn,
      });
      if (res.ok && Array.isArray(res.data?.candles) && res.data.candles.length > 0) {
        candle = res.data.candles[res.data.candles.length - 1];
        if (tf === 'S1') s1QuietUntilMap.delete(cacheKey);
        break;
      }
      if (res.ok && tf === 'S1') {
        boundedSet(s1QuietUntilMap, cacheKey, nowMs + S1_QUIET_BACKOFF_MS, QUOTE_CACHE_MAX);
      }
      if (!res.ok && (res.status === 401 || res.status === 429)) {
        return {
          status: res.status,
          body: { ok: false, error: res.error || 'Exness API request failed.' },
        };
      }
    }

    if (!candle) {
      return { status: 404, body: { ok: false, error: `No recent Exness quote for ${brokerSymbol}.` } };
    }

    const bid = parseFinite(candle.bid?.close ?? candle.close, NaN);
    const ask = parseFinite(candle.ask?.close ?? bid, bid);
    if (!Number.isFinite(bid) || bid <= 0) {
      return { status: 404, body: { ok: false, error: `Invalid Exness quote payload for ${brokerSymbol}.` } };
    }
    const safeAsk = Number.isFinite(ask) && ask > 0 ? ask : bid;
    const mid = (bid + safeAsk) / 2;
    const spread = safeAsk >= bid ? safeAsk - bid : 0;
    const condCached = instrumentConditionsCache.get(`${userId}::${creds.accountId}::${brokerSymbol}`);
    const quote: ExnessDirectQuote = {
      symbol: symKey,
      brokerSymbol,
      bid,
      ask: safeAsk,
      mid,
      spread,
      volume: Math.max(0, parseFinite(candle.volume, 0)),
      timeMs: parseIsoMs(candle.time) || nowMs,
      digits: condCached?.cond.pointDigits ?? inferDefaultDigits(brokerSymbol),
    };

    boundedSet(quoteMicroCache, cacheKey, { quote, expiresAtMs: Date.now() + QUOTE_CACHE_TTL_MS }, QUOTE_CACHE_MAX);
    return { status: 200, body: { ok: true, quote } };
  })();

  inFlightQuotes.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightQuotes.delete(cacheKey);
  }
}

async function pollExnessOperationStatus(
  env: WorkerEnv,
  userId: string,
  creds: ExnessDirectStoredCredentials,
  signingKey: CryptoKey,
  operationId: string,
  fetchFn?: BrokerFetchLike,
): Promise<{
  status: 'pending' | 'confirmed' | 'rejected' | 'failed';
  errorCode?: number;
  errorMessage?: string;
  description?: string;
}> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 250 * attempt));
    }
    const opRes = await exnessAccessPointGet<{
      status?: string;
      error_code?: number;
      error_message?: string;
      description?: string;
    }>({
      env,
      userId,
      creds,
      signingKey,
      pathWithQuery: `/v1/trading/accounts/${creds.accountId}/operations/${encodeURIComponent(operationId)}`,
      fetchFn,
    });
    if (!opRes.ok || !opRes.data?.status) continue;
    const st = String(opRes.data.status).toLowerCase();
    if (st === 'confirmed' || st === 'rejected' || st === 'failed') {
      return {
        status: st,
        errorCode: opRes.data.error_code,
        errorMessage: opRes.data.error_message,
        description: opRes.data.description,
      };
    }
  }
  return { status: 'pending' };
}

function assertLiveTradingAllowed(creds: ExnessDirectStoredCredentials): {
  status: 403;
  body: { ok: false; code: 'READ_ONLY_DATA_MODE'; error: string };
} | null {
  if (creds.connectionPurpose === 'data') {
    return {
      status: 403,
      body: {
        ok: false,
        code: 'READ_ONLY_DATA_MODE',
        error: 'Exness Direct API is set to Data Feed Only mode. Switch to Live Trading or Both to execute live orders.',
      },
    };
  }
  return null;
}

export async function placeExnessDirectOrder(
  env: WorkerEnv,
  userId: string,
  input: {
    symbol: string;
    side: 'BUY' | 'SELL';
    orderType: 'MARKET' | 'LIMIT' | 'STOP';
    lots: number;
    price?: number;
    stopLoss?: number | null;
    takeProfit?: number | null;
    deviation?: number;
    comment?: string;
    idempotencyKey?: string;
  },
  fetchFn?: BrokerFetchLike,
): Promise<{
  status: number;
  body: {
    ok: boolean;
    operationId?: string;
    operationStatus?: string;
    brokerSymbol?: string;
    message?: string;
    error?: string;
    code?: string;
  };
}> {
  const loaded = await loadStoredExnessCreds(env, userId);
  if (!loaded) {
    return { status: 404, body: { ok: false, error: 'Exness Direct API is not connected.' } };
  }
  const { creds } = loaded;
  const readOnlyGuard = assertLiveTradingAllowed(creds);
  if (readOnlyGuard) return readOnlyGuard;

  if (creds.tradeMode === 'trading_disabled') {
    return {
      status: 403,
      body: { ok: false, error: 'Exness account trade_mode is currently trading_disabled.' },
    };
  }
  if (creds.accountStatus === 'close_only') {
    return {
      status: 403,
      body: { ok: false, error: 'Exness account is in close_only status — new orders are restricted.' },
    };
  }

  const lots = Number(input.lots);
  if (!Number.isFinite(lots) || lots <= 0) {
    return { status: 400, body: { ok: false, error: 'Valid positive lot size is required.' } };
  }

  const signingKey = await getCachedSigningKey(creds.privateKey);
  const available = await getAccountInstruments(env, userId, creds, signingKey, fetchFn);
  const brokerSymbol = matchExnessInstrumentName(input.symbol, available);
  if (!brokerSymbol) {
    return { status: 400, body: { ok: false, error: 'Valid Exness instrument symbol is required.' } };
  }

  // Respect instrument-specific point_digits & instant-execution requirements per Exness OpenAPI 3.1.1
  const cond = await getInstrumentConditions(env, userId, creds, signingKey, brokerSymbol, fetchFn);
  const priceDigits = cond.pointDigits;

  const side = String(input.side || '').toUpperCase() === 'SELL' ? 'sell' : 'buy';
  const orderType = String(input.orderType || 'MARKET').toUpperCase();
  const volumeStr = formatDecimalString(lots, 4);
  const slStr =
    input.stopLoss && Number(input.stopLoss) > 0
      ? formatDecimalString(Number(input.stopLoss), priceDigits)
      : '';
  const tpStr =
    input.takeProfit && Number(input.takeProfit) > 0
      ? formatDecimalString(Number(input.takeProfit), priceDigits)
      : '';
  const idemp = input.idempotencyKey || generateExnessIdempotencyKey('ti_ord');

  let pathWithQuery: string;
  let body: Record<string, unknown>;

  if (orderType === 'MARKET') {
    pathWithQuery = `/v1/trading/accounts/${creds.accountId}/positions`;
    let execPriceStr =
      input.price && Number(input.price) > 0
        ? formatDecimalString(Number(input.price), priceDigits)
        : '';
    let deviationStr =
      input.deviation && Number(input.deviation) >= 0
        ? String(Math.floor(Number(input.deviation)))
        : '';

    // Instant Execution accounts require an explicit execution price
    if (cond.execMode === 'instant' && !execPriceStr) {
      const qRes = await fetchExnessDirectQuote(env, userId, brokerSymbol, fetchFn);
      if (qRes.body.ok && qRes.body.quote) {
        const refPx = side === 'buy' ? qRes.body.quote.ask : qRes.body.quote.bid;
        if (refPx > 0) {
          execPriceStr = formatDecimalString(refPx, priceDigits);
          if (!deviationStr) deviationStr = '10';
        }
      }
    }

    body = {
      instrument: brokerSymbol,
      side,
      volume: volumeStr,
      ...(execPriceStr ? { price: execPriceStr } : {}),
      ...(execPriceStr && deviationStr ? { deviation: deviationStr } : {}),
      ...(slStr ? { stop_loss_price: slStr } : {}),
      ...(tpStr ? { take_profit_price: tpStr } : {}),
      ...(input.comment ? { comment: String(input.comment).slice(0, 64) } : {}),
    };
  } else if (orderType === 'LIMIT' || orderType === 'STOP') {
    const px = Number(input.price);
    if (!Number.isFinite(px) || px <= 0) {
      return { status: 400, body: { ok: false, error: `${orderType} order requires a positive price.` } };
    }
    pathWithQuery = `/v1/trading/accounts/${creds.accountId}/orders`;
    body = {
      instrument: brokerSymbol,
      side,
      type: orderType.toLowerCase(),
      volume: volumeStr,
      price: formatDecimalString(px, priceDigits),
      ...(slStr ? { stop_loss_price: slStr } : {}),
      ...(tpStr ? { take_profit_price: tpStr } : {}),
      ...(input.comment ? { comment: String(input.comment).slice(0, 64) } : {}),
    };
  } else {
    return { status: 400, body: { ok: false, error: `Unsupported orderType: ${orderType}` } };
  }

  const ackRes = await exnessSignedFetchJson<{ operation_id?: string; status?: string }>({
    baseUrl: creds.accessPointUrl,
    method: 'POST',
    pathWithQuery,
    apiKey: creds.apiKey,
    privateKey: signingKey,
    body,
    idempotencyKey: idemp,
    rateLimitKey: `${userId}::${creds.accountId}`,
    fetchFn,
  });

  if (!ackRes.ok || !ackRes.data) {
    return {
      status: ackRes.status >= 400 && ackRes.status < 500 ? ackRes.status : 502,
      body: { ok: false, error: ackRes.error || 'Exness rejected order request.' },
    };
  }

  const operationId = String(ackRes.data.operation_id || '');
  if (operationId) {
    const op = await pollExnessOperationStatus(env, userId, creds, signingKey, operationId, fetchFn);
    if (op.status === 'rejected' || op.status === 'failed') {
      const reason = [op.errorMessage, op.description].filter(Boolean).join(': ') || `Exness operation ${op.status}.`;
      return {
        status: 422,
        body: { ok: false, operationId, operationStatus: op.status, brokerSymbol, error: reason },
      };
    }
    return {
      status: 200,
      body: {
        ok: true,
        operationId,
        operationStatus: op.status,
        brokerSymbol,
        message:
          op.status === 'confirmed'
            ? `Exness ${side.toUpperCase()} ${volumeStr} ${brokerSymbol} (${orderType}) confirmed.`
            : `Exness ${side.toUpperCase()} ${volumeStr} ${brokerSymbol} (${orderType}) accepted (Op #${operationId}).`,
      },
    };
  }

  return {
    status: 200,
    body: {
      ok: true,
      operationStatus: 'accepted',
      brokerSymbol,
      message: `Exness ${side.toUpperCase()} ${volumeStr} ${brokerSymbol} (${orderType}) accepted.`,
    },
  };
}

export async function modifyExnessDirectOrder(
  env: WorkerEnv,
  userId: string,
  input: {
    orderId: string;
    symbol?: string;
    price?: number;
    stopLoss?: number | null;
    takeProfit?: number | null;
    idempotencyKey?: string;
  },
  fetchFn?: BrokerFetchLike,
): Promise<{ status: number; body: { ok: boolean; operationId?: string; message?: string; error?: string; code?: string } }> {
  const loaded = await loadStoredExnessCreds(env, userId);
  if (!loaded) {
    return { status: 404, body: { ok: false, error: 'Exness Direct API is not connected.' } };
  }
  const { creds } = loaded;
  const readOnlyGuard = assertLiveTradingAllowed(creds);
  if (readOnlyGuard) return readOnlyGuard;

  const orderId = String(input.orderId || '').trim();
  if (!/^[0-9]{1,20}$/.test(orderId)) {
    return { status: 400, body: { ok: false, error: 'Valid numeric Exness orderId is required.' } };
  }

  const signingKey = await getCachedSigningKey(creds.privateKey);
  const priceDigits = input.symbol ? inferDefaultDigits(input.symbol) : 5;
  const body: Record<string, unknown> = {};
  if (input.price !== undefined && Number(input.price) > 0) {
    body.price = formatDecimalString(Number(input.price), priceDigits);
  }
  if ('stopLoss' in input) {
    body.stop_loss_price =
      input.stopLoss !== null && input.stopLoss !== undefined && Number(input.stopLoss) > 0
        ? formatDecimalString(Number(input.stopLoss), priceDigits)
        : null;
  }
  if ('takeProfit' in input) {
    body.take_profit_price =
      input.takeProfit !== null && input.takeProfit !== undefined && Number(input.takeProfit) > 0
        ? formatDecimalString(Number(input.takeProfit), priceDigits)
        : null;
  }
  if (Object.keys(body).length === 0) {
    return { status: 400, body: { ok: false, error: 'Provide price, stopLoss, or takeProfit to modify.' } };
  }

  const patchRes = await exnessSignedFetchJson<{ operation_id?: string }>({
    baseUrl: creds.accessPointUrl,
    method: 'PATCH',
    pathWithQuery: `/v1/trading/accounts/${creds.accountId}/orders/${orderId}`,
    apiKey: creds.apiKey,
    privateKey: signingKey,
    body,
    idempotencyKey: input.idempotencyKey || generateExnessIdempotencyKey('ti_mod'),
    rateLimitKey: `${userId}::${creds.accountId}`,
    fetchFn,
  });

  if (!patchRes.ok) {
    return {
      status: patchRes.status >= 400 && patchRes.status < 500 ? patchRes.status : 502,
      body: { ok: false, error: patchRes.error || 'Could not modify Exness order.' },
    };
  }
  const operationId = String(patchRes.data?.operation_id || '');
  if (operationId) {
    const op = await pollExnessOperationStatus(env, userId, creds, signingKey, operationId, fetchFn);
    if (op.status === 'rejected' || op.status === 'failed') {
      return { status: 422, body: { ok: false, operationId, error: op.errorMessage || `Modify order ${op.status}.` } };
    }
  }
  return { status: 200, body: { ok: true, operationId, message: `Exness order #${orderId} updated.` } };
}

export async function closeExnessDirectPosition(
  env: WorkerEnv,
  userId: string,
  input: { positionId: string; volume?: number; idempotencyKey?: string },
  fetchFn?: BrokerFetchLike,
): Promise<{ status: number; body: { ok: boolean; operationId?: string; message?: string; error?: string; code?: string } }> {
  const loaded = await loadStoredExnessCreds(env, userId);
  if (!loaded) {
    return { status: 404, body: { ok: false, error: 'Exness Direct API is not connected.' } };
  }
  const { creds } = loaded;
  const readOnlyGuard = assertLiveTradingAllowed(creds);
  if (readOnlyGuard) return readOnlyGuard;

  const positionId = String(input.positionId || '').trim();
  if (!/^[0-9]{1,20}$/.test(positionId)) {
    return { status: 400, body: { ok: false, error: 'Valid numeric Exness positionId is required.' } };
  }

  const signingKey = await getCachedSigningKey(creds.privateKey);
  const volQuery =
    input.volume && Number(input.volume) > 0
      ? `?volume=${encodeURIComponent(formatDecimalString(Number(input.volume), 4))}`
      : '';
  const pathWithQuery = `/v1/trading/accounts/${creds.accountId}/positions/${positionId}${volQuery}`;

  const ackRes = await exnessSignedFetchJson<{ operation_id?: string }>({
    baseUrl: creds.accessPointUrl,
    method: 'DELETE',
    pathWithQuery,
    apiKey: creds.apiKey,
    privateKey: signingKey,
    idempotencyKey: input.idempotencyKey || generateExnessIdempotencyKey('ti_cls'),
    rateLimitKey: `${userId}::${creds.accountId}`,
    fetchFn,
  });

  if (!ackRes.ok) {
    return {
      status: ackRes.status >= 400 && ackRes.status < 500 ? ackRes.status : 502,
      body: { ok: false, error: ackRes.error || 'Could not close Exness position.' },
    };
  }

  const operationId = String(ackRes.data?.operation_id || '');
  if (operationId) {
    const op = await pollExnessOperationStatus(env, userId, creds, signingKey, operationId, fetchFn);
    if (op.status === 'rejected' || op.status === 'failed') {
      return {
        status: 422,
        body: { ok: false, operationId, error: op.errorMessage || `Close position ${op.status}.` },
      };
    }
  }

  return {
    status: 200,
    body: {
      ok: true,
      operationId,
      message: `Exness position #${positionId} close ${operationId ? 'confirmed' : 'submitted'}.`,
    },
  };
}

export async function amendExnessDirectPositionSlTp(
  env: WorkerEnv,
  userId: string,
  input: {
    positionId: string;
    symbol?: string;
    sltpOrderId?: string | null;
    stopLoss?: number | null;
    takeProfit?: number | null;
    idempotencyKey?: string;
  },
  fetchFn?: BrokerFetchLike,
): Promise<{ status: number; body: { ok: boolean; operationId?: string; message?: string; error?: string; code?: string } }> {
  const loaded = await loadStoredExnessCreds(env, userId);
  if (!loaded) {
    return { status: 404, body: { ok: false, error: 'Exness Direct API is not connected.' } };
  }
  const { creds } = loaded;
  const readOnlyGuard = assertLiveTradingAllowed(creds);
  if (readOnlyGuard) return readOnlyGuard;

  const positionId = String(input.positionId || '').trim();
  if (!/^[0-9]{1,20}$/.test(positionId)) {
    return { status: 400, body: { ok: false, error: 'Valid Exness positionId is required.' } };
  }

  const signingKey = await getCachedSigningKey(creds.privateKey);
  let priceDigits = input.symbol ? inferDefaultDigits(input.symbol) : 5;
  if (input.symbol) {
    const cond = await getInstrumentConditions(env, userId, creds, signingKey, input.symbol, fetchFn);
    priceDigits = cond.pointDigits;
  }

  const slVal =
    input.stopLoss !== undefined && input.stopLoss !== null && Number(input.stopLoss) > 0
      ? formatDecimalString(Number(input.stopLoss), priceDigits)
      : null;
  const tpVal =
    input.takeProfit !== undefined && input.takeProfit !== null && Number(input.takeProfit) > 0
      ? formatDecimalString(Number(input.takeProfit), priceDigits)
      : null;
  const existingOrderId = String(input.sltpOrderId || '').trim();
  const idemp = input.idempotencyKey || generateExnessIdempotencyKey('ti_sltp');

  // Case 1: Clearing both SL and TP -> cancel existing SLTP order
  if (!slVal && !tpVal) {
    if (!existingOrderId) {
      return { status: 200, body: { ok: true, message: 'No active SL/TP order on position.' } };
    }
    const delRes = await exnessSignedFetchJson<{ operation_id?: string }>({
      baseUrl: creds.accessPointUrl,
      method: 'DELETE',
      pathWithQuery: `/v1/trading/accounts/${creds.accountId}/orders/${encodeURIComponent(existingOrderId)}`,
      apiKey: creds.apiKey,
      privateKey: signingKey,
      idempotencyKey: idemp,
      rateLimitKey: `${userId}::${creds.accountId}`,
      fetchFn,
    });
    if (!delRes.ok) {
      return {
        status: delRes.status >= 400 && delRes.status < 500 ? delRes.status : 502,
        body: { ok: false, error: delRes.error || 'Could not clear SL/TP order.' },
      };
    }
    return { status: 200, body: { ok: true, operationId: delRes.data?.operation_id, message: `Cleared SL/TP on position #${positionId}.` } };
  }

  // Case 2: Updating existing SLTP order via PATCH
  if (existingOrderId) {
    const patchRes = await exnessSignedFetchJson<{ operation_id?: string }>({
      baseUrl: creds.accessPointUrl,
      method: 'PATCH',
      pathWithQuery: `/v1/trading/accounts/${creds.accountId}/orders/${encodeURIComponent(existingOrderId)}`,
      apiKey: creds.apiKey,
      privateKey: signingKey,
      body: {
        stop_loss_price: slVal,
        take_profit_price: tpVal,
      },
      idempotencyKey: idemp,
      rateLimitKey: `${userId}::${creds.accountId}`,
      fetchFn,
    });
    if (!patchRes.ok) {
      return {
        status: patchRes.status >= 400 && patchRes.status < 500 ? patchRes.status : 502,
        body: { ok: false, error: patchRes.error || 'Could not modify SL/TP order.' },
      };
    }
    const opId = String(patchRes.data?.operation_id || '');
    if (opId) {
      const op = await pollExnessOperationStatus(env, userId, creds, signingKey, opId, fetchFn);
      if (op.status === 'rejected' || op.status === 'failed') {
        return { status: 422, body: { ok: false, operationId: opId, error: op.errorMessage || `SL/TP update ${op.status}.` } };
      }
    }
    return { status: 200, body: { ok: true, operationId: opId, message: `Updated SL/TP on position #${positionId}.` } };
  }

  // Case 3: Creating new SLTP order attached to position
  const createRes = await exnessSignedFetchJson<{ operation_id?: string }>({
    baseUrl: creds.accessPointUrl,
    method: 'POST',
    pathWithQuery: `/v1/trading/accounts/${creds.accountId}/orders`,
    apiKey: creds.apiKey,
    privateKey: signingKey,
    body: {
      position_id: positionId,
      type: 'sltp',
      ...(slVal ? { stop_loss_price: slVal } : {}),
      ...(tpVal ? { take_profit_price: tpVal } : {}),
    },
    idempotencyKey: idemp,
    rateLimitKey: `${userId}::${creds.accountId}`,
    fetchFn,
  });
  if (!createRes.ok) {
    return {
      status: createRes.status >= 400 && createRes.status < 500 ? createRes.status : 502,
      body: { ok: false, error: createRes.error || 'Could not attach SL/TP order.' },
    };
  }
  const opId = String(createRes.data?.operation_id || '');
  if (opId) {
    const op = await pollExnessOperationStatus(env, userId, creds, signingKey, opId, fetchFn);
    if (op.status === 'rejected' || op.status === 'failed') {
      return { status: 422, body: { ok: false, operationId: opId, error: op.errorMessage || `Attach SL/TP ${op.status}.` } };
    }
  }
  return { status: 200, body: { ok: true, operationId: opId, message: `SL/TP attached to position #${positionId}.` } };
}

export async function cancelExnessDirectOrder(
  env: WorkerEnv,
  userId: string,
  orderIdRaw: string,
  fetchFn?: BrokerFetchLike,
): Promise<{ status: number; body: { ok: boolean; operationId?: string; message?: string; error?: string; code?: string } }> {
  const loaded = await loadStoredExnessCreds(env, userId);
  if (!loaded) {
    return { status: 404, body: { ok: false, error: 'Exness Direct API is not connected.' } };
  }
  const { creds } = loaded;
  const readOnlyGuard = assertLiveTradingAllowed(creds);
  if (readOnlyGuard) return readOnlyGuard;

  const orderId = String(orderIdRaw || '').trim();
  if (!/^[0-9]{1,20}$/.test(orderId)) {
    return { status: 400, body: { ok: false, error: 'Valid numeric Exness orderId is required.' } };
  }

  const signingKey = await getCachedSigningKey(creds.privateKey);
  const delRes = await exnessSignedFetchJson<{ operation_id?: string }>({
    baseUrl: creds.accessPointUrl,
    method: 'DELETE',
    pathWithQuery: `/v1/trading/accounts/${creds.accountId}/orders/${orderId}`,
    apiKey: creds.apiKey,
    privateKey: signingKey,
    idempotencyKey: generateExnessIdempotencyKey('ti_cnl'),
    rateLimitKey: `${userId}::${creds.accountId}`,
    fetchFn,
  });
  if (!delRes.ok) {
    return {
      status: delRes.status >= 400 && delRes.status < 500 ? delRes.status : 502,
      body: { ok: false, error: delRes.error || 'Could not cancel Exness order.' },
    };
  }
  return {
    status: 200,
    body: {
      ok: true,
      operationId: delRes.data?.operation_id,
      message: `Exness order #${orderId} cancelled.`,
    },
  };
}

/**
 * Transparent personal market-data hook for `/api/market/candles`.
 */
export async function fetchPersonalExnessDirectCandlesIfEnabled(
  env: WorkerEnv,
  userId: string,
  params: { symbol: string; timeframe: string; limit?: number; endTimeMs?: number },
  fetchFn?: BrokerFetchLike,
): Promise<{ symbol: string; digits: number; candles: ExnessDirectCandle[]; source: string } | null> {
  if (!env.DB || !userId) return null;
  if (!mapTimeframeToExness(params.timeframe)) return null;
  const loaded = await loadStoredExnessCreds(env, userId);
  if (!loaded || normalizeExnessPurpose(loaded.creds.connectionPurpose) === 'trading') {
    return null;
  }
  const res = await fetchExnessDirectCandles(env, userId, params, fetchFn);
  if (res.status !== 200 || !res.body.ok || res.body.candles.length === 0) {
    return null;
  }
  return {
    symbol: res.body.symbol || params.symbol.toUpperCase(),
    digits: res.body.digits ?? inferDefaultDigits(res.body.brokerSymbol || params.symbol),
    candles: res.body.candles,
    source: 'exness_direct_api',
  };
}

/**
 * Transparent personal market-data hook for `/api/market/quote`.
 */
export async function fetchPersonalExnessDirectQuoteIfEnabled(
  env: WorkerEnv,
  userId: string,
  symbol: string,
  fetchFn?: BrokerFetchLike,
): Promise<Record<string, unknown> | null> {
  if (!env.DB || !userId) return null;
  const loaded = await loadStoredExnessCreds(env, userId);
  if (!loaded || normalizeExnessPurpose(loaded.creds.connectionPurpose) === 'trading') {
    return null;
  }
  const res = await fetchExnessDirectQuote(env, userId, symbol, fetchFn);
  if (res.status !== 200 || !res.body.ok || !res.body.quote) {
    return null;
  }
  const q = res.body.quote;
  return {
    ok: true,
    provider: 'EXNESS_API',
    symbol: q.symbol,
    brokerSymbol: q.brokerSymbol,
    price: q.mid,
    bid: q.bid,
    ask: q.ask,
    mid: q.mid,
    spread: q.spread,
    volume: q.volume,
    digits: q.digits ?? inferDefaultDigits(q.brokerSymbol),
    timestampMs: q.timeMs,
    source: 'exness_direct_api',
  };
}
