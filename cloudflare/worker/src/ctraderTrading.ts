/**
 * Spotware cTrader Open API v2 — 24/7 Cloud Vault, OAuth 2.0 & Live Forex/CFD Execution Engine
 * for Insiderview Cloud Edge Worker (Cloudflare Workers + D1).
 *
 * Architecture & Security:
 *  - Supports BOTH:
 *      1. 1-Click App OAuth (when `CTRADER_CLIENT_ID` & `CTRADER_CLIENT_SECRET` Worker secrets are set)
 *         — end users sign in with their cTrader ID with zero developer app setup!
 *      2. BYOK Developer App / Direct Access Token mode — users can connect with their own Spotware
 *         Open API app credentials or access token immediately.
 *  - Stores credentials in `user_broker_connections` under isolated `broker_id = 'ctrader_live'`
 *    encrypted with per-user AES-256-GCM HKDF (`VAULT_MASTER_KEY` / key-rotation CAS).
 *  - Uses `cloudflare:sockets` outbound TLS + RFC 6455 WebSocket client directly to Spotware's
 *    official port `5036` (`demo.ctraderapi.com:5036` / `live.ctraderapi.com:5036`) — bypassing
 *    Cloudflare CDN's non-standard HTTP port restriction with ZERO VPS required!
 *  - Strictly allowlists Spotware hosts (`demo.ctraderapi.com`, `live.ctraderapi.com`,
 *    `id.ctrader.com`, `openapi.ctrader.com`) and NEVER echoes `clientSecret`, `accessToken`,
 *    or `refreshToken` back to any client response.
 */

import type { CloudOhlcCandle, CloudQuoteResponse, WorkerEnv } from './types';
import {
  decryptBrokerCredentialsDetailed,
  encryptBrokerCredentials,
  ensureUserBrokersSchema,
  maskBrokerLabel,
  type BrokerFetchLike,
} from './userBrokers';
import {
  CTRADER_DEFAULT_FX_LOT_SIZE_CENTS,
  CTRADER_OAUTH_ENDPOINTS,
  ProtoOAPayloadType,
  buildCTraderAuthorizeUrl,
  buildCTraderJsonEnvelope,
  ctraderVolumeToLots,
  decodeCTraderMoney,
  decodeCTraderSpotEvent,
  decodeCTraderTrendbar,
  extractCTraderAuthCode,
  getCTraderExecutionRejectionError,
  lotsToCTraderVolume,
  mapInsiderviewTimeframeToCTraderPeriod,
  normalizeCTraderSymbolQuery,
  parseCTraderJsonEnvelope,
  resolveCTraderEndpoint,
  type CTraderConnectionPurpose,
  type CTraderEnvironment,
  type CTraderJsonEnvelope,
  type CTraderRawTrendbar,
  type CTraderSpotQuote,
  type CTraderSymbolDetails,
  type CTraderSymbolLite,
} from '../../../src/services/ctrader/ctraderProtocol';

export const CTRADER_BROKER_ID = 'ctrader_live';
const CTRADER_HTTP_TIMEOUT_MS = 10_000;
const CTRADER_RPC_TIMEOUT_MS = 12_000;
const TOKEN_REFRESH_MARGIN_MS = 5 * 60_000;
const RFC6455_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 8 * 1024 * 1024;
const SYMBOL_CACHE_TTL_MS = 5 * 60_000;
const SYMBOL_CACHE_MAX_ACCOUNTS = 32;
const QUOTE_CACHE_TTL_MS = 1_000;
const QUOTE_CACHE_MAX_ENTRIES = 64;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type CTraderAuthSource = 'app_oauth' | 'byok_oauth' | 'byok_token';
export type { CTraderConnectionPurpose };

export interface CTraderAccountView {
  ctidTraderAccountId: number;
  isLive: boolean;
  traderLogin: number | null;
  brokerTitleShort: string;
  depositCurrency: string;
}

export interface CTraderStoredCredentials {
  brokerId: typeof CTRADER_BROKER_ID;
  authSource: CTraderAuthSource;
  connectionPurpose?: CTraderConnectionPurpose;
  clientId?: string;
  clientSecret?: string;
  accessToken: string;
  refreshToken?: string;
  tokenExpiresAtMs: number;
  environment: CTraderEnvironment;
  selectedAccountId: number | null;
  accounts: CTraderAccountView[];
  maskedLabel: string;
  savedAtMs: number;
}

export interface CTraderLiveStatusView {
  connected: boolean;
  verified: boolean;
  appOAuthConfigured: boolean;
  authSource: CTraderAuthSource | null;
  connectionPurpose: CTraderConnectionPurpose;
  maskedLabel: string | null;
  environment: CTraderEnvironment;
  selectedAccountId: number | null;
  selectedAccount: CTraderAccountView | null;
  accounts: CTraderAccountView[];
  tokenExpiresAtMs: number | null;
  connectedAtMs: number | null;
  updatedAtMs: number | null;
}

export interface CTraderTraderSummary {
  ctidTraderAccountId: number;
  isLive: boolean;
  traderLogin: number | null;
  brokerTitleShort: string;
  balance: number;
  moneyDigits: number;
  leverage: number;
  depositCurrency: string;
}

export interface CTraderPositionView {
  positionId: string;
  symbolId: number;
  symbol: string;
  side: 'BUY' | 'SELL';
  volumeCents: number;
  lots: number;
  entryPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  swap: number;
  commission: number;
  openTimestampMs: number | null;
}

export interface CTraderOrderView {
  orderId: string;
  symbolId: number;
  symbol: string;
  side: 'BUY' | 'SELL';
  orderType: string;
  volumeCents: number;
  lots: number;
  limitPrice: number | null;
  stopPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  status: string;
  label?: string;
}

export interface CTraderRpcTransport {
  send(wireJson: string): Promise<void>;
  receive(timeoutMs: number): Promise<string>;
  close(): Promise<void>;
}

export type CTraderRpcTransportFactory = (target: {
  environment: CTraderEnvironment;
  hostname: string;
  port: number;
  wsUrl: string;
}) => Promise<CTraderRpcTransport>;

interface CfSocketLike {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  close: () => Promise<void>;
}

type CfSocketConnectFn = (
  address: { hostname: string; port: number },
  options?: { secureTransport?: 'on' | 'off' | 'starttls'; allowHalfOpen?: boolean },
) => CfSocketLike;

// ============================================================================
// RFC 6455 Client WebSocket Framing (for Cloudflare Workers `cloudflare:sockets`
// TLS connections to Spotware custom port 5036)
// ============================================================================

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export async function computeRfc6455AcceptKey(secWebSocketKey: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', encoder.encode(`${secWebSocketKey.trim()}${RFC6455_GUID}`));
  return bytesToBase64(new Uint8Array(digest));
}

function normalizeConnectionPurpose(raw?: unknown): CTraderConnectionPurpose {
  if (raw === 'data' || raw === 'trading' || raw === 'both') return raw;
  return 'both';
}

interface SymbolAccountCacheEntry {
  symbols?: CTraderSymbolLite[];
  symbolsExpiresAtMs?: number;
  detailsById: Map<number, { spec: CTraderSymbolDetails; expiresAtMs: number }>;
}

const symbolMetadataCache = new Map<string, SymbolAccountCacheEntry>();
const spotQuoteMicroCache = new Map<string, { quote: CTraderLiveQuoteView; expiresAtMs: number }>();
const inFlightSpotQuotes = new Map<
  string,
  Promise<{ status: number; body: { ok: boolean; quote?: CTraderLiveQuoteView; error?: string; reauthRequired?: boolean } }>
>();

function getSymbolCacheEntry(environment: CTraderEnvironment, accountId: number): SymbolAccountCacheEntry {
  const key = `${environment}:${accountId}`;
  let entry = symbolMetadataCache.get(key);
  if (!entry) {
    if (symbolMetadataCache.size >= SYMBOL_CACHE_MAX_ACCOUNTS) {
      const oldestKey = symbolMetadataCache.keys().next().value;
      if (oldestKey) symbolMetadataCache.delete(oldestKey);
    }
    entry = { detailsById: new Map() };
    symbolMetadataCache.set(key, entry);
  }
  return entry;
}

export function clearCTraderSymbolCache(accountId?: number): void {
  if (!accountId) {
    symbolMetadataCache.clear();
    spotQuoteMicroCache.clear();
    return;
  }
  symbolMetadataCache.delete(`demo:${accountId}`);
  symbolMetadataCache.delete(`live:${accountId}`);
  for (const key of Array.from(spotQuoteMicroCache.keys())) {
    if (key.startsWith(`demo:${accountId}:`) || key.startsWith(`live:${accountId}:`)) {
      spotQuoteMicroCache.delete(key);
    }
  }
}

async function readWithTimeout<T>(
  reader: ReadableStreamDefaultReader<T>,
  timeoutMs: number,
  timeoutMessage: string,
): Promise<ReadableStreamReadResult<T>> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(timeoutMessage)), Math.max(100, timeoutMs));
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
/**
 * Encodes an RFC 6455 masked client WebSocket frame (opcode 0x1 text, 0xA pong, 0x8 close).
 */
export function encodeRfc6455ClientFrame(
  payload: Uint8Array,
  opcode = 0x1,
  maskOverride?: Uint8Array,
): Uint8Array {
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len <= 65_535) headerLen += 2;
  else if (len > 65_535) headerLen += 8;

  const mask = new Uint8Array(4);
  if (maskOverride && maskOverride.length === 4) {
    mask.set(maskOverride);
  } else {
    crypto.getRandomValues(mask);
  }

  const frame = new Uint8Array(headerLen + 4 + len);
  frame[0] = 0x80 | (opcode & 0x0f); // FIN = 1

  let offset = 2;
  if (len < 126) {
    frame[1] = 0x80 | len;
  } else if (len <= 65_535) {
    frame[1] = 0x80 | 126;
    frame[2] = (len >> 8) & 0xff;
    frame[3] = len & 0xff;
    offset = 4;
  } else {
    frame[1] = 0x80 | 127;
    const high = Math.floor(len / 0x1_0000_0000);
    const low = len >>> 0;
    frame[2] = (high >>> 24) & 0xff;
    frame[3] = (high >>> 16) & 0xff;
    frame[4] = (high >>> 8) & 0xff;
    frame[5] = high & 0xff;
    frame[6] = (low >>> 24) & 0xff;
    frame[7] = (low >>> 16) & 0xff;
    frame[8] = (low >>> 8) & 0xff;
    frame[9] = low & 0xff;
    offset = 10;
  }

  frame.set(mask, offset);
  offset += 4;
  for (let i = 0; i < len; i += 1) {
    frame[offset + i] = payload[i] ^ mask[i & 3];
  }
  return frame;
}

export function encodeRfc6455ClientTextFrame(text: string, maskOverride?: Uint8Array): Uint8Array {
  return encodeRfc6455ClientFrame(encoder.encode(text), 0x1, maskOverride);
}

export interface ParsedRfc6455Frame {
  opcode: number;
  fin: boolean;
  payload: Uint8Array;
}

/**
 * Incremental RFC 6455 frame parser supporting split TCP chunks, 7/16/64-bit payload lengths,
 * optional masking, fragmentation, ping/pong, and close frames.
 */
export class Rfc6455FrameParser {
  private buf: Uint8Array = new Uint8Array(0);
  private fragmentedOpcode: number | null = null;
  private fragmentedChunks: Uint8Array[] = [];
  private fragmentedTotalBytes = 0;

  push(chunk: Uint8Array): ParsedRfc6455Frame[] {
    if (chunk.length > 0) {
      this.buf = concatBytes(this.buf, chunk);
    }
    const frames: ParsedRfc6455Frame[] = [];

    while (this.buf.length >= 2) {
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buf.length < offset + 2) break;
        payloadLen = (this.buf[offset] << 8) | this.buf[offset + 1];
        offset += 2;
      } else if (payloadLen === 127) {
        if (this.buf.length < offset + 8) break;
        const high =
          ((this.buf[offset] << 24) >>> 0) +
          (this.buf[offset + 1] << 16) +
          (this.buf[offset + 2] << 8) +
          this.buf[offset + 3];
        const low =
          ((this.buf[offset + 4] << 24) >>> 0) +
          (this.buf[offset + 5] << 16) +
          (this.buf[offset + 6] << 8) +
          this.buf[offset + 7];
        payloadLen = high * 0x1_0000_0000 + low;
        offset += 8;
      }

      if (payloadLen > MAX_FRAME_BYTES) {
        throw new Error('cTrader WebSocket frame exceeded 8MB safety limit.');
      }

      const maskLen = masked ? 4 : 0;
      if (this.buf.length < offset + maskLen + payloadLen) break;

      let maskKey: Uint8Array | null = null;
      if (masked) {
        maskKey = this.buf.subarray(offset, offset + 4);
        offset += 4;
      }

      const rawPayload = this.buf.slice(offset, offset + payloadLen);
      if (maskKey) {
        for (let i = 0; i < rawPayload.length; i += 1) {
          rawPayload[i] = rawPayload[i] ^ maskKey[i & 3];
        }
      }
      this.buf = this.buf.slice(offset + payloadLen);

      // Control frames (ping/pong/close) are never fragmented
      if (opcode >= 0x8) {
        frames.push({ opcode, fin: true, payload: rawPayload });
        continue;
      }

      if (opcode === 0x0) {
        if (this.fragmentedOpcode === null) continue;
        this.fragmentedTotalBytes += rawPayload.length;
        if (this.fragmentedTotalBytes > MAX_FRAME_BYTES) {
          this.fragmentedOpcode = null;
          this.fragmentedChunks = [];
          this.fragmentedTotalBytes = 0;
          throw new Error('cTrader fragmented WebSocket message exceeded 8MB safety limit.');
        }
        this.fragmentedChunks.push(rawPayload);
        if (fin) {
          const combined = new Uint8Array(this.fragmentedTotalBytes);
          let pos = 0;
          for (const c of this.fragmentedChunks) {
            combined.set(c, pos);
            pos += c.length;
          }
          frames.push({ opcode: this.fragmentedOpcode, fin: true, payload: combined });
          this.fragmentedOpcode = null;
          this.fragmentedChunks = [];
          this.fragmentedTotalBytes = 0;
        }
      } else if (!fin) {
        this.fragmentedOpcode = opcode;
        this.fragmentedChunks = [rawPayload];
        this.fragmentedTotalBytes = rawPayload.length;
      } else {
        frames.push({ opcode, fin: true, payload: rawPayload });
      }
    }

    return frames;
  }
}

function findHttpHeaderEnd(buf: Uint8Array): number {
  for (let i = 0; i + 3 < buf.length; i += 1) {
    if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) {
      return i + 4;
    }
  }
  return -1;
}

async function loadCloudflareSocketsConnect(): Promise<CfSocketConnectFn | null> {
  try {
    const specifier = ['cloudflare', 'sockets'].join(':');
    const mod = (await import(/* @vite-ignore */ specifier)) as { connect?: CfSocketConnectFn };
    return typeof mod?.connect === 'function' ? mod.connect : null;
  } catch {
    return null;
  }
}

async function openCloudflareSocketWsTransport(target: {
  hostname: string;
  port: number;
}): Promise<CTraderRpcTransport | null> {
  const cfConnect = await loadCloudflareSocketsConnect();
  if (!cfConnect) return null;

  const socket = cfConnect(
    { hostname: target.hostname, port: target.port },
    { secureTransport: 'on', allowHalfOpen: false },
  );
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  const parser = new Rfc6455FrameParser();
  const textQueue: string[] = [];
  let closed = false;

  const keyBytes = new Uint8Array(16);
  crypto.getRandomValues(keyBytes);
  const wsKey = bytesToBase64(keyBytes);

  const handshakeReq = [
    'GET / HTTP/1.1',
    `Host: ${target.hostname}:${target.port}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Key: ${wsKey}`,
    'Sec-WebSocket-Version: 13',
    'User-Agent: TradingIceberg/1.0',
    '',
    '',
  ].join('\r\n');

  await writer.write(encoder.encode(handshakeReq));

  // Read HTTP 101 handshake response with strict per-read timeout & RFC 6455 Sec-WebSocket-Accept validation
  const expectedAccept = await computeRfc6455AcceptKey(wsKey);
  let handshakeBuf: Uint8Array = new Uint8Array(0);
  const deadline = Date.now() + CTRADER_RPC_TIMEOUT_MS;
  let headerEnd = -1;
  while (headerEnd < 0) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      await socket.close().catch(() => {});
      throw new Error('Timed out waiting for cTrader TLS WebSocket handshake.');
    }
    const { value, done } = await readWithTimeout(
      reader,
      remaining,
      'Timed out waiting for cTrader TLS WebSocket handshake.',
    );
    if (done || !value) {
      await socket.close().catch(() => {});
      throw new Error('cTrader TLS socket closed during WebSocket handshake.');
    }
    handshakeBuf = concatBytes(handshakeBuf, value);
    if (handshakeBuf.length > 16_384) {
      await socket.close().catch(() => {});
      throw new Error('cTrader WebSocket handshake header exceeded safety limit.');
    }
    headerEnd = findHttpHeaderEnd(handshakeBuf);
  }

  const headerText = decoder.decode(handshakeBuf.subarray(0, headerEnd));
  const headerLines = headerText.split('\r\n');
  const firstLine = headerLines[0] || '';
  if (!firstLine.includes(' 101 ')) {
    await socket.close().catch(() => {});
    throw new Error(`cTrader WebSocket upgrade rejected (${firstLine.slice(0, 80)}).`);
  }
  const acceptLine = headerLines.find((line) => line.toLowerCase().startsWith('sec-websocket-accept:'));
  const receivedAccept = acceptLine ? acceptLine.slice(acceptLine.indexOf(':') + 1).trim() : '';
  if (!receivedAccept || receivedAccept !== expectedAccept) {
    await socket.close().catch(() => {});
    throw new Error('cTrader WebSocket handshake failed Sec-WebSocket-Accept verification.');
  }

  const leftover = handshakeBuf.subarray(headerEnd);
  if (leftover.length > 0) {
    for (const frame of parser.push(leftover)) {
      if (frame.opcode === 0x1) textQueue.push(decoder.decode(frame.payload));
      else if (frame.opcode === 0x9) {
        await writer.write(encodeRfc6455ClientFrame(frame.payload, 0xa)).catch(() => {});
      }
    }
  }

  return {
    async send(wireJson: string): Promise<void> {
      if (closed) throw new Error('cTrader socket transport is closed.');
      await writer.write(encodeRfc6455ClientTextFrame(wireJson));
    },
    async receive(timeoutMs: number): Promise<string> {
      if (textQueue.length > 0) return textQueue.shift()!;
      const endAt = Date.now() + Math.max(1_000, timeoutMs);
      while (textQueue.length === 0) {
        const remaining = endAt - Date.now();
        if (remaining <= 0) {
          throw new Error('Timed out waiting for cTrader Open API response.');
        }
        const readResult = await readWithTimeout(
          reader,
          remaining,
          'Timed out waiting for cTrader Open API response.',
        );
        if (readResult.done || !readResult.value) {
          closed = true;
          throw new Error('cTrader Open API socket closed unexpectedly.');
        }
        const frames = parser.push(readResult.value);
        for (const frame of frames) {
          if (frame.opcode === 0x1) {
            textQueue.push(decoder.decode(frame.payload));
          } else if (frame.opcode === 0x9) {
            await writer.write(encodeRfc6455ClientFrame(frame.payload, 0xa)).catch(() => {});
          } else if (frame.opcode === 0x8) {
            closed = true;
            throw new Error('cTrader Open API closed the WebSocket session.');
          }
        }
      }
      return textQueue.shift()!;
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      try {
        await writer.write(encodeRfc6455ClientFrame(new Uint8Array(0), 0x8));
      } catch {
        // Ignore close frame write failure
      }
      try {
        reader.releaseLock();
      } catch {
        // Ignore
      }
      try {
        writer.releaseLock();
      } catch {
        // Ignore
      }
      await socket.close().catch(() => {});
    },
  };
}

async function openStandardWebSocketTransport(wsUrl: string): Promise<CTraderRpcTransport> {
  if (typeof WebSocket === 'undefined') {
    throw new Error('No WebSocket transport available in current runtime.');
  }
  const ws = new WebSocket(wsUrl);
  const queue: string[] = [];
  const waiters: Array<{ resolve: (msg: string) => void; reject: (err: Error) => void }> = [];
  let closedErr: Error | null = null;

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {
        // Ignore
      }
      reject(new Error(`Timed out connecting to ${wsUrl}.`));
    }, CTRADER_RPC_TIMEOUT_MS);

    ws.addEventListener('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error(`Failed to open WebSocket to ${wsUrl}.`));
    });
    ws.addEventListener('message', (ev) => {
      const msg = typeof ev.data === 'string' ? ev.data : '';
      if (!msg) return;
      const waiter = waiters.shift();
      if (waiter) waiter.resolve(msg);
      else queue.push(msg);
    });
    ws.addEventListener('close', () => {
      closedErr = new Error('cTrader WebSocket connection closed.');
      while (waiters.length > 0) {
        waiters.shift()!.reject(closedErr);
      }
    });
  });

  return {
    async send(wireJson: string): Promise<void> {
      if (ws.readyState !== 1) throw new Error('cTrader WebSocket is not open.');
      ws.send(wireJson);
    },
    async receive(timeoutMs: number): Promise<string> {
      if (queue.length > 0) return queue.shift()!;
      if (closedErr) throw closedErr;
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.resolve === onResolve);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(new Error('Timed out waiting for cTrader WebSocket response.'));
        }, Math.max(1_000, timeoutMs));
        const onResolve = (msg: string) => {
          clearTimeout(timer);
          resolve(msg);
        };
        const onReject = (err: Error) => {
          clearTimeout(timer);
          reject(err);
        };
        waiters.push({ resolve: onResolve, reject: onReject });
      });
    },
    async close(): Promise<void> {
      try {
        ws.close(1000, 'done');
      } catch {
        // Ignore
      }
    },
  };
}

async function openDefaultCTraderTransport(target: {
  environment: CTraderEnvironment;
  hostname: string;
  port: number;
  wsUrl: string;
}): Promise<CTraderRpcTransport> {
  const cfTransport = await openCloudflareSocketWsTransport(target);
  if (cfTransport) return cfTransport;
  return openStandardWebSocketTransport(target.wsUrl);
}

class CTraderRpcSession {
  private seq = 0;

  constructor(private readonly transport: CTraderRpcTransport) {}

  async request(
    payloadType: number,
    payload: Record<string, unknown>,
    expectedPayloadTypes: number[],
    timeoutMs = CTRADER_RPC_TIMEOUT_MS,
    onIntermediate?: (env: CTraderJsonEnvelope<Record<string, unknown>>) => void,
  ): Promise<CTraderJsonEnvelope<Record<string, unknown>>> {
    this.seq += 1;
    const clientMsgId = `wk_ct_${Date.now()}_${this.seq}`;
    await this.transport.send(buildCTraderJsonEnvelope(payloadType, payload, clientMsgId));

    const deadline = Date.now() + timeoutMs;
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`cTrader API request timed out (payloadType=${payloadType}).`);
      }
      const raw = await this.transport.receive(remaining);
      const env = parseCTraderJsonEnvelope(raw);
      if (!env) continue;
      if (env.payloadType === ProtoOAPayloadType.HEARTBEAT_EVENT) {
        await this.transport.send(buildCTraderJsonEnvelope(ProtoOAPayloadType.HEARTBEAT_EVENT, {})).catch(() => {});
        continue;
      }

      const matchesMsgId = !env.clientMsgId || env.clientMsgId === clientMsgId;
      if (
        (env.payloadType === ProtoOAPayloadType.PROTO_OA_ERROR_RES ||
          env.payloadType === ProtoOAPayloadType.PROTO_OA_ORDER_ERROR_EVENT) &&
        matchesMsgId
      ) {
        const code = String(env.payload.errorCode || 'CTRADER_ERROR');
        const desc = String(env.payload.description || code);
        throw new Error(`${code}: ${desc}`);
      }

      if (expectedPayloadTypes.includes(env.payloadType) && matchesMsgId) {
        return env;
      }

      if (onIntermediate) {
        onIntermediate(env);
      }
    }
  }

  async waitForPayloadType(
    expectedPayloadTypes: number[],
    predicate: (env: CTraderJsonEnvelope<Record<string, unknown>>) => boolean,
    timeoutMs = 4_500,
  ): Promise<CTraderJsonEnvelope<Record<string, unknown>>> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error('Timed out waiting for live cTrader spot quote.');
      }
      const raw = await this.transport.receive(remaining);
      const env = parseCTraderJsonEnvelope(raw);
      if (!env) continue;
      if (env.payloadType === ProtoOAPayloadType.HEARTBEAT_EVENT) {
        await this.transport.send(buildCTraderJsonEnvelope(ProtoOAPayloadType.HEARTBEAT_EVENT, {})).catch(() => {});
        continue;
      }
      if (env.payloadType === ProtoOAPayloadType.PROTO_OA_ERROR_RES) {
        const code = String(env.payload.errorCode || 'CTRADER_ERROR');
        const desc = String(env.payload.description || code);
        throw new Error(`${code}: ${desc}`);
      }
      if (expectedPayloadTypes.includes(env.payloadType) && predicate(env)) {
        return env;
      }
    }
  }
}

async function withCTraderRpcSession<T>(
  environment: CTraderEnvironment,
  transportFactory: CTraderRpcTransportFactory | undefined,
  fn: (session: CTraderRpcSession) => Promise<T>,
): Promise<T> {
  const target = resolveCTraderEndpoint(environment);
  const transport = transportFactory
    ? await transportFactory(target)
    : await openDefaultCTraderTransport(target);
  const session = new CTraderRpcSession(transport);
  try {
    return await fn(session);
  } finally {
    await transport.close().catch(() => {});
  }
}

// ============================================================================
// App Credentials & OAuth Token Helpers
// ============================================================================

function getAppOAuthSecrets(env: WorkerEnv): { clientId: string; clientSecret: string } | null {
  const clientId = String(env.CTRADER_CLIENT_ID || '').trim();
  const clientSecret = String(env.CTRADER_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

function resolveEffectiveClientCreds(
  env: WorkerEnv,
  stored: { authSource?: CTraderAuthSource; clientId?: string; clientSecret?: string },
): { clientId: string; clientSecret: string } | null {
  const userCid = String(stored.clientId || '').trim();
  const userSec = String(stored.clientSecret || '').trim();
  if (userCid && userSec) {
    return { clientId: userCid, clientSecret: userSec };
  }
  return getAppOAuthSecrets(env);
}

function resolveDefaultRedirectUri(env: WorkerEnv, workerOrigin: string, custom?: string): string {
  const candidate = String(custom || env.CTRADER_REDIRECT_URI || '').trim();
  if (candidate) {
    try {
      const u = new URL(candidate);
      if (u.protocol === 'https:' || (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1'))) {
        return u.toString();
      }
    } catch {
      // Fallback to worker callback
    }
  }
  const cleanOrigin = workerOrigin.replace(/\/+$/, '');
  return `${cleanOrigin}/api/ctrader/oauth-callback`;
}

function withHttpTimeout(): { signal?: AbortSignal; clear: () => void } {
  if (typeof AbortController === 'undefined') return { clear: () => {} };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), CTRADER_HTTP_TIMEOUT_MS);
  return { signal: ac.signal, clear: () => clearTimeout(timer) };
}

export function buildCTraderDirectOAuthUrl(
  env: WorkerEnv,
  workerOrigin: string,
  opts?: { clientId?: string; redirectUri?: string; scope?: 'trading' | 'accounts' },
): { ok: true; loginUrl: string; redirectUri: string; usingAppCredentials: boolean } | { ok: false; error: string } {
  const appSecrets = getAppOAuthSecrets(env);
  const customClientId = String(opts?.clientId || '').trim();
  const clientId = customClientId || appSecrets?.clientId || '';
  if (!clientId) {
    return {
      ok: false,
      error:
        'cTrader 1-Click OAuth is not configured on the server yet. Expand "Use my own cTrader Open API App" and enter your Client ID & Client Secret.',
    };
  }
  const redirectUri = resolveDefaultRedirectUri(env, workerOrigin, opts?.redirectUri);
  const loginUrl = buildCTraderAuthorizeUrl({
    clientId,
    redirectUri,
    scope: opts?.scope === 'accounts' ? 'accounts' : 'trading',
  });
  return {
    ok: true,
    loginUrl,
    redirectUri,
    usingAppCredentials: !customClientId && Boolean(appSecrets),
  };
}

export function renderCTraderOAuthCallbackHtml(
  searchParams: URLSearchParams,
  webAppOrigin?: string,
  allowedOriginsCsv?: string,
): string {
  const escapeHtml = (str: string) =>
    str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  const rawCode = (searchParams.get('code') || '').trim();
  const rawError = (searchParams.get('error') || searchParams.get('error_description') || '').trim();
  const safeCode = escapeHtml(rawCode.replace(/[<>&"']/g, ''));
  const safeError = escapeHtml(rawError.slice(0, 180));

  // Build explicit non-wildcard postMessage target origin list across Web, Custom Domain & Dev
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
  <title>cTrader ID Authorization — TradingIceberg</title>
  <style>
    body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:#0B0F19; color:#F8FAFC; display:grid; place-items:center; min-height:100vh; padding:20px; }
    .box { max-width:440px; width:100%; background:#111827; border:1px solid #334155; border-radius:14px; padding:22px; text-align:center; }
    .badge { display:inline-block; padding:3px 10px; border-radius:99px; font-size:11px; font-weight:800; background:rgba(16,185,129,0.16); color:#34D399; margin-bottom:10px; }
    .code { word-break:break-all; background:#0F172A; border:1px solid #1E293B; border-radius:9px; padding:10px; font-family:monospace; font-size:12px; color:#38BDF8; margin:12px 0; }
    .err { background:rgba(239,68,68,0.14); border:1px solid rgba(239,68,68,0.4); border-radius:9px; padding:10px; font-size:12.5px; color:#FCA5A5; margin:12px 0; }
    button { width:100%; padding:11px; border-radius:9px; border:none; background:#059669; color:#FFF; font-weight:800; font-size:14px; cursor:pointer; }
  </style>
</head>
<body>
  <div class="box">
    <div class="badge">cTrader Open API</div>
    <h2 style="margin:0 0 8px;">${safeError ? 'Authorization Cancelled' : 'cTrader ID Authorized'}</h2>
    ${
      safeError
        ? `<div class="err">${safeError}</div><p style="font-size:12.5px;color:#94A3B8;margin:0;">You can close this window and retry in TradingIceberg.</p>`
        : safeCode
          ? `<p style="font-size:13px;color:#94A3B8;margin:0 0 10px;">Copy this authorization code and paste it into TradingIceberg -> Connect cTrader (or return to the app if auto-filled):</p>
             <div id="codeVal" class="code">${safeCode}</div>
             <button id="copyBtn" onclick="navigator.clipboard.writeText(document.getElementById('codeVal').textContent);this.textContent='Copied! Return to TradingIceberg';">Copy Authorization Code</button>
             <script>
               try {
                 if (window.opener && !window.opener.closed) {
                   var targets = ${JSON.stringify(allowedTargets)};
                   for (var i = 0; i < targets.length; i++) {
                     try { window.opener.postMessage({ type: 'insiderview:ctrader-oauth-code', code: ${JSON.stringify(rawCode)} }, targets[i]); } catch (e) {}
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

export async function exchangeCTraderOAuthCode(
  params: {
    code: string;
    redirectUri: string;
    clientId: string;
    clientSecret: string;
  },
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<
  | { ok: true; accessToken: string; refreshToken: string; expiresInSec: number }
  | { ok: false; error: string }
> {
  const tokenUrl = new URL(CTRADER_OAUTH_ENDPOINTS.token);
  tokenUrl.searchParams.set('grant_type', 'authorization_code');
  tokenUrl.searchParams.set('code', params.code.trim());
  tokenUrl.searchParams.set('redirect_uri', params.redirectUri.trim());
  tokenUrl.searchParams.set('client_id', params.clientId.trim());
  tokenUrl.searchParams.set('client_secret', params.clientSecret.trim());

  const { signal, clear } = withHttpTimeout();
  try {
    const resp = await fetchFn(tokenUrl.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': 'TradingIceberg/1.0' },
      signal,
    });
    const json = (await resp.json().catch(() => ({}))) as {
      accessToken?: string;
      access_token?: string;
      refreshToken?: string;
      refresh_token?: string;
      expiresIn?: number;
      expires_in?: number;
      errorCode?: string;
      description?: string;
      error?: string;
    };
    const accessToken = String(json.accessToken || json.access_token || '').trim();
    const refreshToken = String(json.refreshToken || json.refresh_token || '').trim();
    const expiresInSec = Number(json.expiresIn ?? json.expires_in ?? 2_628_000) || 2_628_000;
    if (!resp.ok || !accessToken) {
      return {
        ok: false,
        error: String(
          json.description || json.errorCode || json.error || `cTrader token exchange failed (HTTP ${resp.status}).`,
        ),
      };
    }
    return { ok: true, accessToken, refreshToken, expiresInSec };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error exchanging cTrader authorization code.',
    };
  } finally {
    clear();
  }
}

export async function refreshCTraderOAuthToken(
  params: {
    refreshToken: string;
    clientId: string;
    clientSecret: string;
  },
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<
  | { ok: true; accessToken: string; refreshToken: string; expiresInSec: number }
  | { ok: false; error: string }
> {
  const tokenUrl = new URL(CTRADER_OAUTH_ENDPOINTS.token);
  tokenUrl.searchParams.set('grant_type', 'refresh_token');
  tokenUrl.searchParams.set('refresh_token', params.refreshToken.trim());
  tokenUrl.searchParams.set('client_id', params.clientId.trim());
  tokenUrl.searchParams.set('client_secret', params.clientSecret.trim());

  const { signal, clear } = withHttpTimeout();
  try {
    const resp = await fetchFn(tokenUrl.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': 'TradingIceberg/1.0' },
      signal,
    });
    const json = (await resp.json().catch(() => ({}))) as {
      accessToken?: string;
      access_token?: string;
      refreshToken?: string;
      refresh_token?: string;
      expiresIn?: number;
      expires_in?: number;
      errorCode?: string;
      description?: string;
    };
    const accessToken = String(json.accessToken || json.access_token || '').trim();
    const refreshToken = String(json.refreshToken || json.refresh_token || params.refreshToken).trim();
    const expiresInSec = Number(json.expiresIn ?? json.expires_in ?? 2_628_000) || 2_628_000;
    if (!resp.ok || !accessToken) {
      return {
        ok: false,
        error: String(json.description || json.errorCode || `cTrader token refresh failed (HTTP ${resp.status}).`),
      };
    }
    return { ok: true, accessToken, refreshToken, expiresInSec };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error refreshing cTrader token.',
    };
  } finally {
    clear();
  }
}

// ============================================================================
// Vault Load / Save / Status / Disconnect
// ============================================================================

async function saveCTraderVault(
  env: WorkerEnv,
  userId: string,
  creds: CTraderStoredCredentials,
  nowMs = Date.now(),
): Promise<void> {
  await ensureUserBrokersSchema(env.DB);
  const encrypted = await encryptBrokerCredentials(
    env,
    userId,
    creds as unknown as Record<string, unknown>,
    CTRADER_BROKER_ID,
  );
  await env.DB.prepare(
    `INSERT INTO user_broker_connections
       (user_id, broker_id, status, verified, is_primary, connect_mode, client_label, encrypted_payload, token_expires_at_ms, connected_at_ms, updated_at_ms)
     VALUES (?, ?, 'connected', 1, 0, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, broker_id) DO UPDATE SET
       status = 'connected',
       verified = 1,
       connect_mode = excluded.connect_mode,
       client_label = excluded.client_label,
       encrypted_payload = excluded.encrypted_payload,
       token_expires_at_ms = excluded.token_expires_at_ms,
       updated_at_ms = excluded.updated_at_ms`,
  )
    .bind(
      userId,
      CTRADER_BROKER_ID,
      creds.authSource,
      creds.maskedLabel,
      encrypted,
      creds.tokenExpiresAtMs,
      creds.savedAtMs || nowMs,
      nowMs,
    )
    .run();
}

async function loadCTraderVault(
  env: WorkerEnv,
  userId: string,
): Promise<{
  creds: CTraderStoredCredentials;
  verified: boolean;
  connectedAtMs: number;
  updatedAtMs: number;
} | null> {
  if (!env.DB) return null;
  await ensureUserBrokersSchema(env.DB);
  const row = await env.DB.prepare(
    `SELECT status, verified, encrypted_payload, connected_at_ms, updated_at_ms
     FROM user_broker_connections
     WHERE user_id = ? AND broker_id = ?
     LIMIT 1`,
  )
    .bind(userId, CTRADER_BROKER_ID)
    .first<{
      status: string;
      verified: number;
      encrypted_payload: string;
      connected_at_ms: number;
      updated_at_ms: number;
    }>();

  if (!row || row.status !== 'connected' || !row.encrypted_payload) return null;
  const decrypted = await decryptBrokerCredentialsDetailed(
    env,
    userId,
    row.encrypted_payload,
    CTRADER_BROKER_ID,
  );
  if (!decrypted.data) return null;
  const creds = decrypted.data as unknown as CTraderStoredCredentials;
  if (!creds.accessToken) return null;

  if (decrypted.needsReEncrypt) {
    try {
      const upgraded = await encryptBrokerCredentials(
        env,
        userId,
        decrypted.data,
        CTRADER_BROKER_ID,
      );
      await env.DB.prepare(
        `UPDATE user_broker_connections
         SET encrypted_payload = ?, updated_at_ms = ?
         WHERE user_id = ? AND broker_id = ? AND encrypted_payload = ?`,
      )
        .bind(upgraded, Date.now(), userId, CTRADER_BROKER_ID, row.encrypted_payload)
        .run();
    } catch {
      // Non-fatal lazy re-encryption
    }
  }

  return {
    creds,
    verified: Number(row.verified) === 1,
    connectedAtMs: Number(row.connected_at_ms) || 0,
    updatedAtMs: Number(row.updated_at_ms) || 0,
  };
}

function buildStatusView(
  env: WorkerEnv,
  loaded: {
    creds: CTraderStoredCredentials;
    verified: boolean;
    connectedAtMs: number;
    updatedAtMs: number;
  } | null,
): CTraderLiveStatusView {
  const appOAuthConfigured = Boolean(getAppOAuthSecrets(env));
  if (!loaded) {
    return {
      connected: false,
      verified: false,
      appOAuthConfigured,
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
    };
  }
  const { creds } = loaded;
  const selectedAccount =
    creds.accounts.find((a) => a.ctidTraderAccountId === creds.selectedAccountId) ||
    creds.accounts[0] ||
    null;
  return {
    connected: true,
    verified: loaded.verified,
    appOAuthConfigured,
    authSource: creds.authSource,
    connectionPurpose: normalizeConnectionPurpose(creds.connectionPurpose),
    maskedLabel: creds.maskedLabel || null,
    environment: selectedAccount ? (selectedAccount.isLive ? 'live' : 'demo') : creds.environment,
    selectedAccountId: selectedAccount?.ctidTraderAccountId ?? creds.selectedAccountId ?? null,
    selectedAccount,
    accounts: creds.accounts,
    tokenExpiresAtMs: creds.tokenExpiresAtMs || null,
    connectedAtMs: loaded.connectedAtMs || null,
    updatedAtMs: loaded.updatedAtMs || null,
  };
}

export async function getCTraderLiveStatus(
  env: WorkerEnv,
  userId: string,
): Promise<CTraderLiveStatusView> {
  const loaded = await loadCTraderVault(env, userId);
  return buildStatusView(env, loaded);
}

export async function disconnectCTraderAccount(
  env: WorkerEnv,
  userId: string,
): Promise<{ status: number; body: { ok: boolean; message?: string; error?: string } }> {
  if (!env.DB) return { status: 503, body: { ok: false, error: 'Database unavailable.' } };
  const existing = await loadCTraderVault(env, userId);
  if (existing?.creds?.selectedAccountId) {
    clearCTraderSymbolCache(existing.creds.selectedAccountId);
  }
  await ensureUserBrokersSchema(env.DB);
  await env.DB.prepare(
    `DELETE FROM user_broker_connections WHERE user_id = ? AND broker_id = ?`,
  )
    .bind(userId, CTRADER_BROKER_ID)
    .run();
  return {
    status: 200,
    body: { ok: true, message: 'cTrader Open API session & encrypted tokens wiped.' },
  };
}

export async function updateCTraderConnectionPurpose(
  env: WorkerEnv,
  userId: string,
  purposeRaw: unknown,
): Promise<{
  status: number;
  body: { ok: boolean; status?: CTraderLiveStatusView; message?: string; error?: string };
}> {
  if (purposeRaw !== 'data' && purposeRaw !== 'trading' && purposeRaw !== 'both') {
    return { status: 400, body: { ok: false, error: 'connectionPurpose must be "data", "trading", or "both".' } };
  }
  const loaded = await loadCTraderVault(env, userId);
  if (!loaded) {
    return { status: 400, body: { ok: false, error: 'cTrader account is not connected yet.' } };
  }
  const nowMs = Date.now();
  loaded.creds.connectionPurpose = purposeRaw;
  await saveCTraderVault(env, userId, loaded.creds, nowMs);
  const label =
    purposeRaw === 'data'
      ? 'Data Feed Only (Read-Only)'
      : purposeRaw === 'trading'
        ? 'Live Trading Only'
        : 'Both (Data + Live Trading)';
  return {
    status: 200,
    body: {
      ok: true,
      status: buildStatusView(env, {
        creds: loaded.creds,
        verified: loaded.verified,
        connectedAtMs: loaded.connectedAtMs,
        updatedAtMs: nowMs,
      }),
      message: `Updated cTrader connection mode to ${label}.`,
    },
  };
}

function assertCTraderTradingAllowed(creds: CTraderStoredCredentials): { ok: true } | { ok: false; status: number; error: string } {
  if (normalizeConnectionPurpose(creds.connectionPurpose) === 'data') {
    return {
      ok: false,
      status: 403,
      error:
        'READ_ONLY_DATA_MODE: cTrader is connected in Data Feed Only mode. Switch to "Live Trading" or "Both" in Connect settings to place or modify orders.',
    };
  }
  return { ok: true };
}

async function ensureFreshCTraderSessionCreds(
  env: WorkerEnv,
  userId: string,
  fetchFn: BrokerFetchLike,
  preloadedVault?: {
    creds: CTraderStoredCredentials;
    verified: boolean;
    connectedAtMs: number;
    updatedAtMs: number;
  } | null,
): Promise<
  | {
      ok: true;
      creds: CTraderStoredCredentials;
      clientId: string;
      clientSecret: string;
      accountId: number;
      environment: CTraderEnvironment;
    }
  | { ok: false; status: number; error: string; reauthRequired?: boolean }
> {
  const loaded = preloadedVault !== undefined ? preloadedVault : await loadCTraderVault(env, userId);
  if (!loaded) {
    return { ok: false, status: 400, error: 'cTrader account is not connected yet.', reauthRequired: true };
  }
  const { creds } = loaded;
  const appPair = resolveEffectiveClientCreds(env, creds);
  if (!appPair) {
    return {
      ok: false,
      status: 400,
      error: 'cTrader Client ID & Secret are unavailable. Reconnect your cTrader account.',
      reauthRequired: true,
    };
  }

  // Proactive auto-refresh when token is near expiry
  if (
    creds.refreshToken &&
    creds.tokenExpiresAtMs > 0 &&
    creds.tokenExpiresAtMs - Date.now() < TOKEN_REFRESH_MARGIN_MS
  ) {
    const refreshed = await refreshCTraderOAuthToken(
      {
        refreshToken: creds.refreshToken,
        clientId: appPair.clientId,
        clientSecret: appPair.clientSecret,
      },
      fetchFn,
    );
    if (refreshed.ok) {
      creds.accessToken = refreshed.accessToken;
      creds.refreshToken = refreshed.refreshToken;
      creds.tokenExpiresAtMs = Date.now() + refreshed.expiresInSec * 1000;
      await saveCTraderVault(env, userId, creds);
    } else if (creds.tokenExpiresAtMs <= Date.now()) {
      return {
        ok: false,
        status: 401,
        error: `cTrader token expired and refresh failed: ${refreshed.error}`,
        reauthRequired: true,
      };
    }
  }

  const selected =
    creds.accounts.find((a) => a.ctidTraderAccountId === creds.selectedAccountId) ||
    creds.accounts[0] ||
    null;
  const accountId = selected?.ctidTraderAccountId ?? creds.selectedAccountId ?? 0;
  if (!accountId) {
    return {
      ok: false,
      status: 400,
      error: 'No cTrader trading account selected. Please reconnect or choose an account.',
    };
  }
  const environment: CTraderEnvironment = selected
    ? selected.isLive
      ? 'live'
      : 'demo'
    : creds.environment;

  return {
    ok: true,
    creds,
    clientId: appPair.clientId,
    clientSecret: appPair.clientSecret,
    accountId,
    environment,
  };
}

// ============================================================================
// Core cTrader RPC Flows (Connect, Accounts, Balance, Symbols, Candles, Trade)
// ============================================================================

function parseAccountsPayload(payload: Record<string, unknown>): CTraderAccountView[] {
  const rawList = Array.isArray(payload.ctidTraderAccount) ? payload.ctidTraderAccount : [];
  return rawList
    .map((item) => {
      const rec = item as Record<string, unknown>;
      const id = Number(rec.ctidTraderAccountId);
      if (!Number.isFinite(id) || id <= 0) return null;
      return {
        ctidTraderAccountId: id,
        isLive: Boolean(rec.isLive),
        traderLogin: Number.isFinite(Number(rec.traderLogin)) ? Number(rec.traderLogin) : null,
        brokerTitleShort: String(rec.brokerTitleShort || 'cTrader'),
        depositCurrency: String(rec.depositCurrency || 'USD'),
      } satisfies CTraderAccountView;
    })
    .filter((x): x is CTraderAccountView => x !== null);
}

function parseSymbolsListPayload(payload: Record<string, unknown>): CTraderSymbolLite[] {
  const rawList = Array.isArray(payload.symbol) ? payload.symbol : [];
  return rawList
    .map((item): CTraderSymbolLite | null => {
      const rec = item as Record<string, unknown>;
      const symbolId = Number(rec.symbolId);
      const symbolName = String(rec.symbolName || '').trim();
      if (!Number.isFinite(symbolId) || !symbolName) return null;
      return {
        symbolId,
        symbolName,
        enabled: rec.enabled !== false,
        description: typeof rec.description === 'string' ? rec.description : undefined,
        baseAssetId: Number.isFinite(Number(rec.baseAssetId)) ? Number(rec.baseAssetId) : undefined,
        quoteAssetId: Number.isFinite(Number(rec.quoteAssetId)) ? Number(rec.quoteAssetId) : undefined,
      };
    })
    .filter((x): x is CTraderSymbolLite => x !== null);
}

async function getSymbolsListCachedOnSession(
  session: CTraderRpcSession,
  environment: CTraderEnvironment,
  accountId: number,
): Promise<CTraderSymbolLite[]> {
  const nowMs = Date.now();
  const cache = getSymbolCacheEntry(environment, accountId);
  if (cache.symbols && cache.symbolsExpiresAtMs && cache.symbolsExpiresAtMs > nowMs) {
    return cache.symbols;
  }
  const listRes = await session.request(
    ProtoOAPayloadType.PROTO_OA_SYMBOLS_LIST_REQ,
    { ctidTraderAccountId: accountId, includeArchivedSymbols: false },
    [ProtoOAPayloadType.PROTO_OA_SYMBOLS_LIST_RES],
  );
  const symbols = parseSymbolsListPayload(listRes.payload);
  cache.symbols = symbols;
  cache.symbolsExpiresAtMs = nowMs + SYMBOL_CACHE_TTL_MS;
  return symbols;
}

async function resolveSymbolDetailsOnSession(
  session: CTraderRpcSession,
  environment: CTraderEnvironment,
  accountId: number,
  symbolQueryOrId: string | number,
): Promise<CTraderSymbolDetails | null> {
  const symbols = await getSymbolsListCachedOnSession(session, environment, accountId);

  let matched: CTraderSymbolLite | undefined;
  if (typeof symbolQueryOrId === 'number' && Number.isFinite(symbolQueryOrId)) {
    matched = symbols.find((s) => s.symbolId === symbolQueryOrId);
  } else {
    const target = normalizeCTraderSymbolQuery(String(symbolQueryOrId));
    matched =
      symbols.find((s) => normalizeCTraderSymbolQuery(s.symbolName) === target) ||
      symbols.find((s) => normalizeCTraderSymbolQuery(s.symbolName).startsWith(target));
  }
  if (!matched) return null;

  const nowMs = Date.now();
  const cache = getSymbolCacheEntry(environment, accountId);
  const cachedDetail = cache.detailsById.get(matched.symbolId);
  if (cachedDetail && cachedDetail.expiresAtMs > nowMs) {
    return cachedDetail.spec;
  }

  const detailRes = await session.request(
    ProtoOAPayloadType.PROTO_OA_SYMBOL_BY_ID_REQ,
    { ctidTraderAccountId: accountId, symbolId: [matched.symbolId] },
    [ProtoOAPayloadType.PROTO_OA_SYMBOL_BY_ID_RES],
  );
  const detailArr = Array.isArray(detailRes.payload.symbol) ? detailRes.payload.symbol : [];
  const d = (detailArr[0] || {}) as Record<string, unknown>;

  const digits = Number.isFinite(Number(d.digits)) ? Number(d.digits) : 5;
  const pipPosition = Number.isFinite(Number(d.pipPosition)) ? Number(d.pipPosition) : Math.max(0, digits - 1);
  const lotSize =
    Number.isFinite(Number(d.lotSize)) && Number(d.lotSize) > 0
      ? Number(d.lotSize)
      : CTRADER_DEFAULT_FX_LOT_SIZE_CENTS;
  const stepVolume =
    Number.isFinite(Number(d.stepVolume)) && Number(d.stepVolume) > 0
      ? Number(d.stepVolume)
      : Math.max(1, Math.round(lotSize / 100));
  const minVolume =
    Number.isFinite(Number(d.minVolume)) && Number(d.minVolume) > 0 ? Number(d.minVolume) : stepVolume;
  const maxVolume =
    Number.isFinite(Number(d.maxVolume)) && Number(d.maxVolume) > 0 ? Number(d.maxVolume) : lotSize * 500;

  const spec: CTraderSymbolDetails = {
    ...matched,
    digits,
    pipPosition,
    lotSize,
    minVolume,
    maxVolume,
    stepVolume,
  };
  cache.detailsById.set(matched.symbolId, { spec, expiresAtMs: nowMs + SYMBOL_CACHE_TTL_MS });
  return spec;
}

export async function connectCTraderAccount(
  env: WorkerEnv,
  userId: string,
  workerOrigin: string,
  input: {
    authCodeOrUrl?: string;
    accessToken?: string;
    refreshToken?: string;
    clientId?: string;
    clientSecret?: string;
    redirectUri?: string;
    preferredAccountId?: number;
    preferredEnvironment?: CTraderEnvironment;
    connectionPurpose?: CTraderConnectionPurpose;
  },
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
  transportFactory?: CTraderRpcTransportFactory,
): Promise<{
  status: number;
  body: { ok: boolean; status?: CTraderLiveStatusView; message?: string; error?: string };
}> {
  if (!env.DB) return { status: 503, body: { ok: false, error: 'Database unavailable.' } };

  const appSecrets = getAppOAuthSecrets(env);
  const userClientId = String(input.clientId || '').trim();
  const userClientSecret = String(input.clientSecret || '').trim();
  const usingByokCreds = Boolean(userClientId || userClientSecret);

  if (usingByokCreds && (!userClientId || !userClientSecret)) {
    return {
      status: 400,
      body: { ok: false, error: 'Provide both cTrader Client ID and Client Secret for custom app mode.' },
    };
  }

  const effectiveClientId = usingByokCreds ? userClientId : appSecrets?.clientId || '';
  const effectiveClientSecret = usingByokCreds ? userClientSecret : appSecrets?.clientSecret || '';
  if (!effectiveClientId || !effectiveClientSecret) {
    return {
      status: 400,
      body: {
        ok: false,
        error:
          'cTrader Client ID & Client Secret are required. Expand "Use my own cTrader Open API App" or configure Worker secrets.',
      },
    };
  }

  let accessToken = String(input.accessToken || '').trim();
  let refreshToken = String(input.refreshToken || '').trim();
  let tokenExpiresAtMs = Date.now() + 30 * 24 * 60 * 60 * 1000;
  let authSource: CTraderAuthSource = usingByokCreds ? 'byok_token' : 'app_oauth';

  const extractedCode = extractCTraderAuthCode(String(input.authCodeOrUrl || ''));
  if (extractedCode && !accessToken) {
    const redirectUri = resolveDefaultRedirectUri(env, workerOrigin, input.redirectUri);
    const exchanged = await exchangeCTraderOAuthCode(
      {
        code: extractedCode,
        redirectUri,
        clientId: effectiveClientId,
        clientSecret: effectiveClientSecret,
      },
      fetchFn,
    );
    if (!exchanged.ok) {
      return { status: 401, body: { ok: false, error: exchanged.error } };
    }
    accessToken = exchanged.accessToken;
    refreshToken = exchanged.refreshToken;
    tokenExpiresAtMs = Date.now() + exchanged.expiresInSec * 1000;
    authSource = usingByokCreds ? 'byok_oauth' : 'app_oauth';
  }

  if (!accessToken) {
    return {
      status: 400,
      body: {
        ok: false,
        error: 'Paste your cTrader OAuth redirect URL / authorization code, or provide an Access Token.',
      },
    };
  }

  // Step 1 + Step 2 (Optimized): Discover accounts & reuse the SAME TLS socket for Account Auth when environments match!
  const discoveryEnv: CTraderEnvironment = input.preferredEnvironment === 'live' ? 'live' : 'demo';
  const requestedId = Number(input.preferredAccountId);
  let accounts: CTraderAccountView[] = [];
  let selected: CTraderAccountView | null = null;
  let alreadyAuthedOnSession = false;

  try {
    await withCTraderRpcSession(discoveryEnv, transportFactory, async (session) => {
      await session.request(
        ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_REQ,
        { clientId: effectiveClientId, clientSecret: effectiveClientSecret },
        [ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_RES],
      );
      const accRes = await session.request(
        ProtoOAPayloadType.PROTO_OA_GET_ACCOUNTS_BY_ACCESS_TOKEN_REQ,
        { accessToken },
        [ProtoOAPayloadType.PROTO_OA_GET_ACCOUNTS_BY_ACCESS_TOKEN_RES],
      );
      accounts = parseAccountsPayload(accRes.payload);
      if (accounts.length === 0) return;

      selected =
        (Number.isFinite(requestedId) && requestedId > 0
          ? accounts.find((a) => a.ctidTraderAccountId === requestedId)
          : undefined) ||
        (input.preferredEnvironment
          ? accounts.find((a) => (input.preferredEnvironment === 'live' ? a.isLive : !a.isLive))
          : undefined) ||
        accounts[0];

      const pickedEnv: CTraderEnvironment = selected.isLive ? 'live' : 'demo';
      if (pickedEnv === discoveryEnv) {
        await session.request(
          ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_REQ,
          { ctidTraderAccountId: selected.ctidTraderAccountId, accessToken },
          [ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_RES],
        );
        alreadyAuthedOnSession = true;
      }
    });
  } catch (err) {
    return {
      status: 401,
      body: {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to verify cTrader Open API session.',
      },
    };
  }

  if (accounts.length === 0 || !selected) {
    return {
      status: 400,
      body: {
        ok: false,
        error: 'No cTrader trading accounts found under this cTrader ID. Create a Demo or Live cTrader account with your broker first.',
      },
    };
  }

  const pickedAccount: CTraderAccountView = selected;
  const targetEnv: CTraderEnvironment = pickedAccount.isLive ? 'live' : 'demo';

  // Only open a second socket if the chosen account resides on the opposite environment (Demo <-> Live)
  if (!alreadyAuthedOnSession) {
    try {
      await withCTraderRpcSession(targetEnv, transportFactory, async (session) => {
        await session.request(
          ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_REQ,
          { clientId: effectiveClientId, clientSecret: effectiveClientSecret },
          [ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_RES],
        );
        await session.request(
          ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_REQ,
          { ctidTraderAccountId: pickedAccount.ctidTraderAccountId, accessToken },
          [ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_RES],
        );
      });
    } catch (err) {
      return {
        status: 401,
        body: {
          ok: false,
          error: err instanceof Error ? err.message : 'cTrader account authorization failed.',
        },
      };
    }
  }

  const nowMs = Date.now();
  const connectionPurpose = normalizeConnectionPurpose(input.connectionPurpose);
  const labelPrefix = `${pickedAccount.brokerTitleShort} ${pickedAccount.isLive ? 'LIVE' : 'DEMO'}`;
  const maskedLabel = `${labelPrefix} #${maskBrokerLabel(String(pickedAccount.traderLogin ?? pickedAccount.ctidTraderAccountId))}`;

  const creds: CTraderStoredCredentials = {
    brokerId: CTRADER_BROKER_ID,
    authSource,
    connectionPurpose,
    ...(usingByokCreds ? { clientId: userClientId, clientSecret: userClientSecret } : {}),
    accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    tokenExpiresAtMs,
    environment: targetEnv,
    selectedAccountId: pickedAccount.ctidTraderAccountId,
    accounts,
    maskedLabel,
    savedAtMs: nowMs,
  };

  await saveCTraderVault(env, userId, creds, nowMs);

  return {
    status: 200,
    body: {
      ok: true,
      status: buildStatusView(env, {
        creds,
        verified: true,
        connectedAtMs: nowMs,
        updatedAtMs: nowMs,
      }),
      message: `Connected ${pickedAccount.brokerTitleShort} (${pickedAccount.isLive ? 'LIVE' : 'DEMO'} · ${accounts.length} account${accounts.length === 1 ? '' : 's'} discovered).`,
    },
  };
}

export async function selectCTraderAccount(
  env: WorkerEnv,
  userId: string,
  ctidTraderAccountId: number,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
  transportFactory?: CTraderRpcTransportFactory,
): Promise<{
  status: number;
  body: { ok: boolean; status?: CTraderLiveStatusView; message?: string; error?: string };
}> {
  const fresh = await ensureFreshCTraderSessionCreds(env, userId, fetchFn);
  if (!fresh.ok) {
    return { status: fresh.status, body: { ok: false, error: fresh.error } };
  }
  const targetAccount = fresh.creds.accounts.find((a) => a.ctidTraderAccountId === ctidTraderAccountId);
  if (!targetAccount) {
    return { status: 404, body: { ok: false, error: 'Selected cTrader account was not found in your cTrader ID.' } };
  }

  const targetEnv: CTraderEnvironment = targetAccount.isLive ? 'live' : 'demo';
  try {
    await withCTraderRpcSession(targetEnv, transportFactory, async (session) => {
      await session.request(
        ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_REQ,
        { clientId: fresh.clientId, clientSecret: fresh.clientSecret },
        [ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_RES],
      );
      await session.request(
        ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_REQ,
        { ctidTraderAccountId: targetAccount.ctidTraderAccountId, accessToken: fresh.creds.accessToken },
        [ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_RES],
      );
    });
  } catch (err) {
    return {
      status: 401,
      body: { ok: false, error: err instanceof Error ? err.message : 'Failed to authorize selected account.' },
    };
  }

  const nowMs = Date.now();
  fresh.creds.selectedAccountId = targetAccount.ctidTraderAccountId;
  fresh.creds.environment = targetEnv;
  fresh.creds.maskedLabel = `${targetAccount.brokerTitleShort} ${targetAccount.isLive ? 'LIVE' : 'DEMO'} #${maskBrokerLabel(String(targetAccount.traderLogin ?? targetAccount.ctidTraderAccountId))}`;
  await saveCTraderVault(env, userId, fresh.creds, nowMs);

  return {
    status: 200,
    body: {
      ok: true,
      status: buildStatusView(env, {
        creds: fresh.creds,
        verified: true,
        connectedAtMs: fresh.creds.savedAtMs,
        updatedAtMs: nowMs,
      }),
      message: `Switched active cTrader account to ${targetAccount.brokerTitleShort} (${targetAccount.isLive ? 'LIVE' : 'DEMO'}).`,
    },
  };
}

export async function fetchCTraderAccountInfo(
  env: WorkerEnv,
  userId: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
  transportFactory?: CTraderRpcTransportFactory,
): Promise<{
  status: number;
  body: { ok: boolean; account?: CTraderTraderSummary; error?: string; reauthRequired?: boolean };
}> {
  const fresh = await ensureFreshCTraderSessionCreds(env, userId, fetchFn);
  if (!fresh.ok) {
    return { status: fresh.status, body: { ok: false, error: fresh.error, reauthRequired: fresh.reauthRequired } };
  }

  const meta = fresh.creds.accounts.find((a) => a.ctidTraderAccountId === fresh.accountId);
  try {
    const trader = await withCTraderRpcSession(fresh.environment, transportFactory, async (session) => {
      await session.request(
        ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_REQ,
        { clientId: fresh.clientId, clientSecret: fresh.clientSecret },
        [ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_RES],
      );
      await session.request(
        ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_REQ,
        { ctidTraderAccountId: fresh.accountId, accessToken: fresh.creds.accessToken },
        [ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_RES],
      );
      const res = await session.request(
        ProtoOAPayloadType.PROTO_OA_TRADER_REQ,
        { ctidTraderAccountId: fresh.accountId },
        [ProtoOAPayloadType.PROTO_OA_TRADER_RES],
      );
      return (res.payload.trader || res.payload) as Record<string, unknown>;
    });

    const moneyDigits = Number.isFinite(Number(trader.moneyDigits)) ? Number(trader.moneyDigits) : 2;
    const balance = decodeCTraderMoney(Number(trader.balance ?? 0), moneyDigits);
    const leverageInCents = Number(trader.leverageInCents ?? 10_000);
    const leverage = leverageInCents > 0 ? Math.round(leverageInCents / 100) : 100;

    return {
      status: 200,
      body: {
        ok: true,
        account: {
          ctidTraderAccountId: fresh.accountId,
          isLive: meta?.isLive ?? fresh.environment === 'live',
          traderLogin: Number.isFinite(Number(trader.traderLogin))
            ? Number(trader.traderLogin)
            : meta?.traderLogin ?? null,
          brokerTitleShort: meta?.brokerTitleShort || 'cTrader',
          balance,
          moneyDigits,
          leverage,
          depositCurrency: meta?.depositCurrency || 'USD',
        },
      },
    };
  } catch (err) {
    return {
      status: 502,
      body: { ok: false, error: err instanceof Error ? err.message : 'Failed to fetch cTrader balance.' },
    };
  }
}

export async function fetchCTraderSymbols(
  env: WorkerEnv,
  userId: string,
  query = '',
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
  transportFactory?: CTraderRpcTransportFactory,
): Promise<{
  status: number;
  body: { ok: boolean; symbols: CTraderSymbolLite[]; error?: string };
}> {
  const fresh = await ensureFreshCTraderSessionCreds(env, userId, fetchFn);
  if (!fresh.ok) {
    return { status: fresh.status, body: { ok: false, symbols: [], error: fresh.error } };
  }

  try {
    const allSymbols = await withCTraderRpcSession(fresh.environment, transportFactory, async (session) => {
      await session.request(
        ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_REQ,
        { clientId: fresh.clientId, clientSecret: fresh.clientSecret },
        [ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_RES],
      );
      await session.request(
        ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_REQ,
        { ctidTraderAccountId: fresh.accountId, accessToken: fresh.creds.accessToken },
        [ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_RES],
      );
      const allSymbols = await getSymbolsListCachedOnSession(session, fresh.environment, fresh.accountId);
      return allSymbols;
    });

    const cleanQuery = normalizeCTraderSymbolQuery(query);
    const filtered = allSymbols
      .filter((s) => s.enabled)
      .filter((s) => {
        if (!cleanQuery) return true;
        return (
          normalizeCTraderSymbolQuery(s.symbolName).includes(cleanQuery) ||
          String(s.description || '').toUpperCase().includes(cleanQuery)
        );
      })
      .slice(0, 200);

    return { status: 200, body: { ok: true, symbols: filtered } };
  } catch (err) {
    return {
      status: 502,
      body: { ok: false, symbols: [], error: err instanceof Error ? err.message : 'Failed to load cTrader symbols.' },
    };
  }
}

export async function fetchCTraderCandles(
  env: WorkerEnv,
  userId: string,
  params: {
    symbol: string;
    timeframe?: string;
    limit?: number;
    fromMs?: number;
    toMs?: number;
  },
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
  transportFactory?: CTraderRpcTransportFactory,
  preloadedVault?: {
    creds: CTraderStoredCredentials;
    verified: boolean;
    connectedAtMs: number;
    updatedAtMs: number;
  } | null,
): Promise<{
  status: number;
  body: {
    ok: boolean;
    symbol?: string;
    symbolId?: number;
    digits?: number;
    timeframe?: string;
    candles: CloudOhlcCandle[];
    error?: string;
  };
}> {
  const fresh = await ensureFreshCTraderSessionCreds(env, userId, fetchFn, preloadedVault);
  if (!fresh.ok) {
    return { status: fresh.status, body: { ok: false, candles: [], error: fresh.error } };
  }

  const period = mapInsiderviewTimeframeToCTraderPeriod(params.timeframe || '15m');
  const limit = Math.min(1000, Math.max(10, Math.floor(Number(params.limit) || 250)));
  const toMs = Number.isFinite(Number(params.toMs)) && Number(params.toMs) > 0 ? Number(params.toMs) : Date.now();
  const fromMs =
    Number.isFinite(Number(params.fromMs)) && Number(params.fromMs) > 0
      ? Number(params.fromMs)
      : Math.max(0, toMs - period.barMs * (limit + 5));

  try {
    const out = await withCTraderRpcSession(fresh.environment, transportFactory, async (session) => {
      await session.request(
        ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_REQ,
        { clientId: fresh.clientId, clientSecret: fresh.clientSecret },
        [ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_RES],
      );
      await session.request(
        ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_REQ,
        { ctidTraderAccountId: fresh.accountId, accessToken: fresh.creds.accessToken },
        [ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_RES],
      );
      const spec = await resolveSymbolDetailsOnSession(session, fresh.environment, fresh.accountId, params.symbol);
      if (!spec) {
        throw new Error(`Symbol "${params.symbol}" not found on this cTrader account.`);
      }
      const res = await session.request(
        ProtoOAPayloadType.PROTO_OA_GET_TRENDBARS_REQ,
        {
          ctidTraderAccountId: fresh.accountId,
          symbolId: spec.symbolId,
          period: period.periodCode,
          fromTimestamp: Math.floor(fromMs),
          toTimestamp: Math.floor(toMs),
          count: limit,
        },
        [ProtoOAPayloadType.PROTO_OA_GET_TRENDBARS_RES],
      );
      const rawBars = Array.isArray(res.payload.trendbar) ? (res.payload.trendbar as CTraderRawTrendbar[]) : [];
      const candles = rawBars
        .map((bar, idx) => decodeCTraderTrendbar(bar, spec.digits, idx < rawBars.length - 1))
        .filter((c): c is CloudOhlcCandle => c !== null)
        .sort((a, b) => a.openTimeMs - b.openTimeMs);
      return { spec, candles };
    });

    return {
      status: 200,
      body: {
        ok: true,
        symbol: out.spec.symbolName,
        symbolId: out.spec.symbolId,
        digits: out.spec.digits,
        timeframe: params.timeframe || '15m',
        candles: out.candles,
      },
    };
  } catch (err) {
    return {
      status: 502,
      body: {
        ok: false,
        candles: [],
        error: err instanceof Error ? err.message : 'Failed to fetch cTrader historical candles.',
      },
    };
  }
}

export interface CTraderLiveQuoteView extends CloudQuoteResponse {
  symbolId: number;
  spread: number | null;
  digits: number;
  environment: CTraderEnvironment;
}

/**
 * Fetches a genuine real-time Bid/Ask/Mid spot quote directly from Spotware cTrader
 * (`PROTO_OA_SUBSCRIBE_SPOTS_REQ 2127` -> `PROTO_OA_SPOT_EVENT 2131` -> `UNSUBSCRIBE 2129`).
 * Reuses the warm per-isolate symbol metadata cache for fast ~150ms single-socket quotes.
 */
export async function fetchCTraderSpotQuote(
  env: WorkerEnv,
  userId: string,
  symbol: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
  transportFactory?: CTraderRpcTransportFactory,
  preloadedVault?: {
    creds: CTraderStoredCredentials;
    verified: boolean;
    connectedAtMs: number;
    updatedAtMs: number;
  } | null,
): Promise<{
  status: number;
  body: { ok: boolean; quote?: CTraderLiveQuoteView; error?: string; reauthRequired?: boolean };
}> {
  const cleanSym = String(symbol || '').trim();
  if (!cleanSym) {
    return { status: 400, body: { ok: false, error: 'Symbol is required.' } };
  }
  const fresh = await ensureFreshCTraderSessionCreds(env, userId, fetchFn, preloadedVault);
  if (!fresh.ok) {
    return { status: fresh.status, body: { ok: false, error: fresh.error, reauthRequired: fresh.reauthRequired } };
  }

  const normSym = normalizeCTraderSymbolQuery(cleanSym);
  const quoteCacheKey = `${fresh.environment}:${fresh.accountId}:${normSym}`;
  const nowMs = Date.now();
  const cachedQuote = spotQuoteMicroCache.get(quoteCacheKey);
  if (cachedQuote && cachedQuote.expiresAtMs > nowMs) {
    return { status: 200, body: { ok: true, quote: cachedQuote.quote } };
  }

  const existingInFlight = inFlightSpotQuotes.get(quoteCacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const task = (async (): Promise<{
    status: number;
    body: { ok: boolean; quote?: CTraderLiveQuoteView; error?: string; reauthRequired?: boolean };
  }> => {
    try {
      const out = await withCTraderRpcSession(fresh.environment, transportFactory, async (session) => {
        await session.request(
          ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_REQ,
          { clientId: fresh.clientId, clientSecret: fresh.clientSecret },
          [ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_RES],
        );
        await session.request(
          ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_REQ,
          { ctidTraderAccountId: fresh.accountId, accessToken: fresh.creds.accessToken },
          [ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_RES],
        );
        const spec = await resolveSymbolDetailsOnSession(session, fresh.environment, fresh.accountId, cleanSym);
        if (!spec) {
          throw new Error(`Symbol "${cleanSym}" not found on your cTrader account.`);
        }

        const earlyHolder: { spot: CTraderSpotQuote | null } = { spot: null };
        await session.request(
          ProtoOAPayloadType.PROTO_OA_SUBSCRIBE_SPOTS_REQ,
          {
            ctidTraderAccountId: fresh.accountId,
            symbolId: [spec.symbolId],
            subscribeToSpotTimestamp: true,
          },
          [ProtoOAPayloadType.PROTO_OA_SUBSCRIBE_SPOTS_RES],
          CTRADER_RPC_TIMEOUT_MS,
          (intermediate) => {
            if (
              intermediate.payloadType === ProtoOAPayloadType.PROTO_OA_SPOT_EVENT &&
              Number(intermediate.payload.symbolId) === spec.symbolId
            ) {
              const decoded = decodeCTraderSpotEvent(
                intermediate.payload as { symbolId?: number; bid?: number; ask?: number; timestamp?: number },
                spec.digits,
              );
              if (decoded && decoded.mid !== null) {
                earlyHolder.spot = decoded;
              }
            }
          },
        );

        let spot: CTraderSpotQuote | null = earlyHolder.spot;
        if (!spot) {
          const spotEnv = await session.waitForPayloadType(
            [ProtoOAPayloadType.PROTO_OA_SPOT_EVENT],
            (ev) => {
              if (Number(ev.payload.symbolId) !== spec.symbolId) return false;
              const d = decodeCTraderSpotEvent(
                ev.payload as { symbolId?: number; bid?: number; ask?: number; timestamp?: number },
                spec.digits,
              );
              return Boolean(d && d.mid !== null);
            },
            4_500,
          );
          spot = decodeCTraderSpotEvent(
            spotEnv.payload as { symbolId?: number; bid?: number; ask?: number; timestamp?: number },
            spec.digits,
          );
        }

        // Best-effort clean unsubscribe before closing socket
        await session
          .request(
            ProtoOAPayloadType.PROTO_OA_UNSUBSCRIBE_SPOTS_REQ,
            { ctidTraderAccountId: fresh.accountId, symbolId: [spec.symbolId] },
            [ProtoOAPayloadType.PROTO_OA_UNSUBSCRIBE_SPOTS_RES],
            1_500,
          )
          .catch(() => {});

        if (!spot || spot.mid === null) {
          throw new Error(`No live spot quote received for ${spec.symbolName}.`);
        }

        return { spec, spot };
      });

      const quote: CTraderLiveQuoteView = {
        ok: true,
        provider: 'CTRADER',
        symbol: out.spec.symbolName,
        symbolId: out.spec.symbolId,
        price: out.spot.mid!,
        bid: out.spot.bid,
        ask: out.spot.ask,
        spread: out.spot.spread,
        digits: out.spec.digits,
        changePercent: null,
        updatedAtMs: out.spot.timestampMs,
        environment: fresh.environment,
        source: `personal_broker:ctrader_${fresh.environment}`,
      };

      if (spotQuoteMicroCache.size >= QUOTE_CACHE_MAX_ENTRIES) {
        const oldestKey = spotQuoteMicroCache.keys().next().value;
        if (oldestKey) spotQuoteMicroCache.delete(oldestKey);
      }
      spotQuoteMicroCache.set(quoteCacheKey, { quote, expiresAtMs: Date.now() + QUOTE_CACHE_TTL_MS });

      return { status: 200, body: { ok: true, quote } };
    } catch (err) {
      return {
        status: 502,
        body: { ok: false, error: err instanceof Error ? err.message : 'Failed to fetch live cTrader spot quote.' },
      };
    }
  })();

  inFlightSpotQuotes.set(quoteCacheKey, task);
  try {
    return await task;
  } finally {
    if (inFlightSpotQuotes.get(quoteCacheKey) === task) {
      inFlightSpotQuotes.delete(quoteCacheKey);
    }
  }
}

const CTRADER_NATIVE_CANDLE_TFS = new Set<string>([
  '1m', '2m', '3m', '4m', '5m', '10m', '15m', '30m',
  '1h', '4h', '12h', '1D', '1W', '1M',
]);

/**
 * Transparent Personal Chart Data helper for `/api/market/quote`.
 * Returns `null` immediately (zero network calls) if the user hasn't connected cTrader
 * OR explicitly chose `Live Trading Only` (`connectionPurpose === 'trading'`).
 * Passes the decrypted vault straight through so D1 + AES-256-GCM only execute ONCE.
 */
export async function fetchPersonalCTraderQuoteIfEnabled(
  env: WorkerEnv,
  userId: string,
  symbol: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
  transportFactory?: CTraderRpcTransportFactory,
): Promise<CTraderLiveQuoteView | null> {
  if (!userId || !env.DB) return null;
  const loaded = await loadCTraderVault(env, userId);
  if (!loaded || normalizeConnectionPurpose(loaded.creds.connectionPurpose) === 'trading') {
    return null;
  }
  const res = await fetchCTraderSpotQuote(env, userId, symbol, fetchFn, transportFactory, loaded);
  return res.body.ok && res.body.quote ? res.body.quote : null;
}

/**
 * Transparent Personal Chart Data helper for `/api/market/candles`.
 * Returns `null` immediately when cTrader is not connected, is in `Live Trading Only` mode,
 * or the timeframe is not a native Trendbar interval (e.g. `1s` / `1T` falls back to resampler).
 * Passes the decrypted vault straight through so D1 + AES-256-GCM only execute ONCE.
 */
export async function fetchPersonalCTraderCandlesIfEnabled(
  env: WorkerEnv,
  userId: string,
  params: { symbol: string; timeframe: string; limit?: number; endTimeMs?: number },
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
  transportFactory?: CTraderRpcTransportFactory,
): Promise<{ candles: CloudOhlcCandle[]; source: string; symbol: string; digits: number } | null> {
  if (!userId || !env.DB) return null;
  if (!CTRADER_NATIVE_CANDLE_TFS.has(params.timeframe)) return null;
  const loaded = await loadCTraderVault(env, userId);
  if (!loaded || normalizeConnectionPurpose(loaded.creds.connectionPurpose) === 'trading') {
    return null;
  }
  const res = await fetchCTraderCandles(
    env,
    userId,
    {
      symbol: params.symbol,
      timeframe: params.timeframe,
      limit: params.limit,
      toMs: params.endTimeMs,
    },
    fetchFn,
    transportFactory,
    loaded,
  );
  if (!res.body.ok || res.body.candles.length === 0) return null;
  return {
    candles: res.body.candles,
    source: `personal_broker:ctrader_${loaded.creds.environment}`,
    symbol: res.body.symbol || params.symbol,
    digits: res.body.digits ?? 5,
  };
}

function normalizeTradeSide(raw: unknown): 'BUY' | 'SELL' {
  if (raw === 2 || String(raw || '').toUpperCase() === 'SELL') return 'SELL';
  return 'BUY';
}

async function collectReconcileOnSession(
  session: CTraderRpcSession,
  environment: CTraderEnvironment,
  accountId: number,
): Promise<{ positions: CTraderPositionView[]; orders: CTraderOrderView[] }> {
  const reconcileRes = await session.request(
    ProtoOAPayloadType.PROTO_OA_RECONCILE_REQ,
    { ctidTraderAccountId: accountId },
    [ProtoOAPayloadType.PROTO_OA_RECONCILE_RES],
  );
  const symbols = await getSymbolsListCachedOnSession(session, environment, accountId);

  const symNameById = new Map<number, string>();
  for (const s of symbols) symNameById.set(s.symbolId, s.symbolName);

  const rawPositions = Array.isArray(reconcileRes.payload.position)
    ? (reconcileRes.payload.position as Array<Record<string, unknown>>)
    : [];
  const rawOrders = Array.isArray(reconcileRes.payload.order)
    ? (reconcileRes.payload.order as Array<Record<string, unknown>>)
    : [];

  const activeIds = new Set<number>();
  for (const p of rawPositions) {
    const td = (p.tradeData || {}) as Record<string, unknown>;
    const sid = Number(td.symbolId ?? p.symbolId);
    if (Number.isFinite(sid) && sid > 0) activeIds.add(sid);
  }
  for (const o of rawOrders) {
    const td = (o.tradeData || {}) as Record<string, unknown>;
    const sid = Number(td.symbolId ?? o.symbolId);
    if (Number.isFinite(sid) && sid > 0) activeIds.add(sid);
  }

  const lotSizeById = new Map<number, number>();
  const cache = getSymbolCacheEntry(environment, accountId);
  const nowMs = Date.now();
  const missingIds: number[] = [];
  for (const sid of activeIds) {
    const cached = cache.detailsById.get(sid);
    if (cached && cached.expiresAtMs > nowMs) {
      lotSizeById.set(sid, cached.spec.lotSize);
    } else {
      missingIds.push(sid);
    }
  }

  if (missingIds.length > 0) {
    try {
      const detailRes = await session.request(
        ProtoOAPayloadType.PROTO_OA_SYMBOL_BY_ID_REQ,
        { ctidTraderAccountId: accountId, symbolId: missingIds },
        [ProtoOAPayloadType.PROTO_OA_SYMBOL_BY_ID_RES],
      );
      const dList = Array.isArray(detailRes.payload.symbol)
        ? (detailRes.payload.symbol as Array<Record<string, unknown>>)
        : [];
      for (const d of dList) {
        const sid = Number(d.symbolId);
        const ls = Number(d.lotSize);
        if (Number.isFinite(sid) && Number.isFinite(ls) && ls > 0) {
          lotSizeById.set(sid, ls);
          const digits = Number.isFinite(Number(d.digits)) ? Number(d.digits) : 5;
          const stepVolume = Number.isFinite(Number(d.stepVolume)) && Number(d.stepVolume) > 0
            ? Number(d.stepVolume)
            : Math.max(1, Math.round(ls / 100));
          cache.detailsById.set(sid, {
            spec: {
              symbolId: sid,
              symbolName: symNameById.get(sid) || `#${sid}`,
              enabled: true,
              digits,
              pipPosition: Number.isFinite(Number(d.pipPosition)) ? Number(d.pipPosition) : Math.max(0, digits - 1),
              lotSize: ls,
              minVolume: Number.isFinite(Number(d.minVolume)) && Number(d.minVolume) > 0 ? Number(d.minVolume) : stepVolume,
              maxVolume: Number.isFinite(Number(d.maxVolume)) && Number(d.maxVolume) > 0 ? Number(d.maxVolume) : ls * 500,
              stepVolume,
            },
            expiresAtMs: nowMs + SYMBOL_CACHE_TTL_MS,
          });
        }
      }
    } catch {
      // Fallback to default FX lotSize if broker skips batch symbol detail
    }
  }

  const positions: CTraderPositionView[] = rawPositions.map((p) => {
    const td = (p.tradeData || {}) as Record<string, unknown>;
    const symbolId = Number(td.symbolId ?? p.symbolId ?? 0);
    const volumeCents = Number(td.volume ?? p.volume ?? 0);
    const lotSize = lotSizeById.get(symbolId) ?? CTRADER_DEFAULT_FX_LOT_SIZE_CENTS;
    const moneyDigits = Number.isFinite(Number(p.moneyDigits)) ? Number(p.moneyDigits) : 2;
    return {
      positionId: String(p.positionId ?? ''),
      symbolId,
      symbol: symNameById.get(symbolId) || `#${symbolId}`,
      side: normalizeTradeSide(td.tradeSide ?? p.tradeSide),
      volumeCents,
      lots: ctraderVolumeToLots(volumeCents, lotSize),
      entryPrice: Number(p.price ?? 0) || 0,
      stopLoss: Number.isFinite(Number(p.stopLoss)) && Number(p.stopLoss) > 0 ? Number(p.stopLoss) : null,
      takeProfit:
        Number.isFinite(Number(p.takeProfit)) && Number(p.takeProfit) > 0 ? Number(p.takeProfit) : null,
      swap: decodeCTraderMoney(Number(p.swap ?? 0), moneyDigits),
      commission: decodeCTraderMoney(Number(p.commission ?? 0), moneyDigits),
      openTimestampMs: Number.isFinite(Number(td.openTimestamp)) ? Number(td.openTimestamp) : null,
    };
  });

  const orders: CTraderOrderView[] = rawOrders.map((o) => {
    const td = (o.tradeData || {}) as Record<string, unknown>;
    const symbolId = Number(td.symbolId ?? o.symbolId ?? 0);
    const volumeCents = Number(td.volume ?? o.volume ?? 0);
    const lotSize = lotSizeById.get(symbolId) ?? CTRADER_DEFAULT_FX_LOT_SIZE_CENTS;
    return {
      orderId: String(o.orderId ?? ''),
      symbolId,
      symbol: symNameById.get(symbolId) || `#${symbolId}`,
      side: normalizeTradeSide(td.tradeSide ?? o.tradeSide),
      orderType: String(o.orderType || 'LIMIT').toUpperCase(),
      volumeCents,
      lots: ctraderVolumeToLots(volumeCents, lotSize),
      limitPrice:
        Number.isFinite(Number(o.limitPrice)) && Number(o.limitPrice) > 0 ? Number(o.limitPrice) : null,
      stopPrice:
        Number.isFinite(Number(o.stopPrice)) && Number(o.stopPrice) > 0 ? Number(o.stopPrice) : null,
      stopLoss: Number.isFinite(Number(o.stopLoss)) && Number(o.stopLoss) > 0 ? Number(o.stopLoss) : null,
      takeProfit:
        Number.isFinite(Number(o.takeProfit)) && Number(o.takeProfit) > 0 ? Number(o.takeProfit) : null,
      status: String(o.orderStatus || 'ORDER_STATUS_ACCEPTED'),
      label: typeof td.label === 'string' ? td.label : undefined,
    };
  });

  return { positions, orders };
}

/**
 * Single-socket batched snapshot returning Balance + Open Positions + Pending Orders
 * over ONE TLS WebSocket session (halves Spotware RTTs and Worker subrequests).
 */
export async function fetchCTraderSnapshot(
  env: WorkerEnv,
  userId: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
  transportFactory?: CTraderRpcTransportFactory,
): Promise<{
  status: number;
  body: {
    ok: boolean;
    account?: CTraderTraderSummary;
    positions: CTraderPositionView[];
    orders: CTraderOrderView[];
    error?: string;
    reauthRequired?: boolean;
  };
}> {
  const fresh = await ensureFreshCTraderSessionCreds(env, userId, fetchFn);
  if (!fresh.ok) {
    return {
      status: fresh.status,
      body: { ok: false, positions: [], orders: [], error: fresh.error, reauthRequired: fresh.reauthRequired },
    };
  }
  const meta = fresh.creds.accounts.find((a) => a.ctidTraderAccountId === fresh.accountId);
  try {
    const out = await withCTraderRpcSession(fresh.environment, transportFactory, async (session) => {
      await session.request(
        ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_REQ,
        { clientId: fresh.clientId, clientSecret: fresh.clientSecret },
        [ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_RES],
      );
      await session.request(
        ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_REQ,
        { ctidTraderAccountId: fresh.accountId, accessToken: fresh.creds.accessToken },
        [ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_RES],
      );
      const traderRes = await session.request(
        ProtoOAPayloadType.PROTO_OA_TRADER_REQ,
        { ctidTraderAccountId: fresh.accountId },
        [ProtoOAPayloadType.PROTO_OA_TRADER_RES],
      );
      const trader = (traderRes.payload.trader || traderRes.payload) as Record<string, unknown>;
      const moneyDigits = Number.isFinite(Number(trader.moneyDigits)) ? Number(trader.moneyDigits) : 2;
      const balance = decodeCTraderMoney(Number(trader.balance ?? 0), moneyDigits);
      const leverageInCents = Number(trader.leverageInCents ?? 10_000);
      const leverage = leverageInCents > 0 ? Math.round(leverageInCents / 100) : 100;
      const account: CTraderTraderSummary = {
        ctidTraderAccountId: fresh.accountId,
        isLive: meta?.isLive ?? fresh.environment === 'live',
        traderLogin: Number.isFinite(Number(trader.traderLogin))
          ? Number(trader.traderLogin)
          : meta?.traderLogin ?? null,
        brokerTitleShort: meta?.brokerTitleShort || 'cTrader',
        balance,
        moneyDigits,
        leverage,
        depositCurrency: meta?.depositCurrency || 'USD',
      };
      const book = await collectReconcileOnSession(session, fresh.environment, fresh.accountId);
      return { account, ...book };
    });
    return {
      status: 200,
      body: { ok: true, account: out.account, positions: out.positions, orders: out.orders },
    };
  } catch (err) {
    return {
      status: 502,
      body: {
        ok: false,
        positions: [],
        orders: [],
        error: err instanceof Error ? err.message : 'Failed to fetch cTrader snapshot.',
      },
    };
  }
}

export async function fetchCTraderReconcile(
  env: WorkerEnv,
  userId: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
  transportFactory?: CTraderRpcTransportFactory,
): Promise<{
  status: number;
  body: {
    ok: boolean;
    positions: CTraderPositionView[];
    orders: CTraderOrderView[];
    error?: string;
    reauthRequired?: boolean;
  };
}> {
  const fresh = await ensureFreshCTraderSessionCreds(env, userId, fetchFn);
  if (!fresh.ok) {
    return {
      status: fresh.status,
      body: { ok: false, positions: [], orders: [], error: fresh.error, reauthRequired: fresh.reauthRequired },
    };
  }

  try {
    const out = await withCTraderRpcSession(fresh.environment, transportFactory, async (session) => {
      await session.request(
        ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_REQ,
        { clientId: fresh.clientId, clientSecret: fresh.clientSecret },
        [ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_RES],
      );
      await session.request(
        ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_REQ,
        { ctidTraderAccountId: fresh.accountId, accessToken: fresh.creds.accessToken },
        [ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_RES],
      );
      return collectReconcileOnSession(session, fresh.environment, fresh.accountId);
    });

    return { status: 200, body: { ok: true, positions: out.positions, orders: out.orders } };
  } catch (err) {
    return {
      status: 502,
      body: {
        ok: false,
        positions: [],
        orders: [],
        error: err instanceof Error ? err.message : 'Failed to sync cTrader positions and orders.',
      },
    };
  }
}

export async function placeCTraderOrder(
  env: WorkerEnv,
  userId: string,
  input: {
    symbol: string;
    side: 'BUY' | 'SELL';
    orderType: 'MARKET' | 'LIMIT' | 'STOP';
    lots: number;
    limitPrice?: number;
    stopPrice?: number;
    stopLoss?: number;
    takeProfit?: number;
    comment?: string;
    label?: string;
  },
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
  transportFactory?: CTraderRpcTransportFactory,
): Promise<{
  status: number;
  body: {
    ok: boolean;
    orderId?: string;
    positionId?: string;
    executionType?: string;
    normalizedLots?: number;
    message?: string;
    error?: string;
  };
}> {
  const symbolClean = String(input.symbol || '').trim();
  if (!symbolClean) {
    return { status: 400, body: { ok: false, error: 'Symbol is required (e.g. EURUSD, XAUUSD).' } };
  }
  if (!Number.isFinite(input.lots) || input.lots <= 0) {
    return { status: 400, body: { ok: false, error: 'Lot size must be a positive number (e.g. 0.01).' } };
  }
  if (input.orderType === 'LIMIT' && (!Number.isFinite(Number(input.limitPrice)) || Number(input.limitPrice) <= 0)) {
    return { status: 400, body: { ok: false, error: 'Valid limitPrice is required for LIMIT orders.' } };
  }
  if (input.orderType === 'STOP' && (!Number.isFinite(Number(input.stopPrice)) || Number(input.stopPrice) <= 0)) {
    return { status: 400, body: { ok: false, error: 'Valid stopPrice is required for STOP orders.' } };
  }

  const fresh = await ensureFreshCTraderSessionCreds(env, userId, fetchFn);
  if (!fresh.ok) {
    return { status: fresh.status, body: { ok: false, error: fresh.error } };
  }
  const guard = assertCTraderTradingAllowed(fresh.creds);
  if (!guard.ok) {
    return { status: guard.status, body: { ok: false, error: guard.error } };
  }

  try {
    const exec = await withCTraderRpcSession(fresh.environment, transportFactory, async (session) => {
      await session.request(
        ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_REQ,
        { clientId: fresh.clientId, clientSecret: fresh.clientSecret },
        [ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_RES],
      );
      await session.request(
        ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_REQ,
        { ctidTraderAccountId: fresh.accountId, accessToken: fresh.creds.accessToken },
        [ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_RES],
      );

      const spec = await resolveSymbolDetailsOnSession(session, fresh.environment, fresh.accountId, symbolClean);
      if (!spec) {
        throw new Error(`Symbol "${symbolClean}" not found on your cTrader account.`);
      }

      const vol = lotsToCTraderVolume(input.lots, spec);
      if (!vol.ok) {
        throw new Error(vol.error);
      }

      const orderPayload: Record<string, unknown> = {
        ctidTraderAccountId: fresh.accountId,
        symbolId: spec.symbolId,
        orderType: input.orderType,
        tradeSide: input.side === 'SELL' ? 'SELL' : 'BUY',
        volume: vol.volumeCents,
        label: String(input.label || 'TradingIceberg').slice(0, 64),
        comment: String(input.comment || 'Placed via TradingIceberg').slice(0, 100),
      };
      if (input.orderType === 'LIMIT' && Number(input.limitPrice) > 0) {
        orderPayload.limitPrice = Number(input.limitPrice);
      }
      if (input.orderType === 'STOP' && Number(input.stopPrice) > 0) {
        orderPayload.stopPrice = Number(input.stopPrice);
      }
      if (Number.isFinite(Number(input.stopLoss)) && Number(input.stopLoss) > 0) {
        orderPayload.stopLoss = Number(input.stopLoss);
      }
      if (Number.isFinite(Number(input.takeProfit)) && Number(input.takeProfit) > 0) {
        orderPayload.takeProfit = Number(input.takeProfit);
      }

      const res = await session.request(
        ProtoOAPayloadType.PROTO_OA_NEW_ORDER_REQ,
        orderPayload,
        [ProtoOAPayloadType.PROTO_OA_EXECUTION_EVENT],
      );
      const rejection = getCTraderExecutionRejectionError(res.payload);
      if (rejection) {
        throw new Error(rejection);
      }
      const orderObj = (res.payload.order || {}) as Record<string, unknown>;
      const posObj = (res.payload.position || {}) as Record<string, unknown>;
      return {
        symbolName: spec.symbolName,
        normalizedLots: vol.normalizedLots,
        orderId: orderObj.orderId !== undefined ? String(orderObj.orderId) : undefined,
        positionId: posObj.positionId !== undefined ? String(posObj.positionId) : undefined,
        executionType: String(res.payload.executionType || 'ORDER_ACCEPTED'),
      };
    });

    return {
      status: 200,
      body: {
        ok: true,
        orderId: exec.orderId,
        positionId: exec.positionId,
        executionType: exec.executionType,
        normalizedLots: exec.normalizedLots,
        message: `cTrader ${input.side} ${exec.normalizedLots} lot ${exec.symbolName} (${input.orderType}) submitted.`,
      },
    };
  } catch (err) {
    return {
      status: 400,
      body: { ok: false, error: err instanceof Error ? err.message : 'cTrader order rejected.' },
    };
  }
}

export async function amendCTraderOrder(
  env: WorkerEnv,
  userId: string,
  input: {
    orderId: string;
    limitPrice?: number;
    stopPrice?: number;
    stopLoss?: number;
    takeProfit?: number;
  },
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
  transportFactory?: CTraderRpcTransportFactory,
): Promise<{ status: number; body: { ok: boolean; message?: string; error?: string } }> {
  const orderId = Number(input.orderId);
  if (!Number.isFinite(orderId) || orderId <= 0) {
    return { status: 400, body: { ok: false, error: 'Valid numeric orderId is required.' } };
  }
  const fresh = await ensureFreshCTraderSessionCreds(env, userId, fetchFn);
  if (!fresh.ok) {
    return { status: fresh.status, body: { ok: false, error: fresh.error } };
  }
  const guard = assertCTraderTradingAllowed(fresh.creds);
  if (!guard.ok) {
    return { status: guard.status, body: { ok: false, error: guard.error } };
  }
  try {
    await withCTraderRpcSession(fresh.environment, transportFactory, async (session) => {
      await session.request(
        ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_REQ,
        { clientId: fresh.clientId, clientSecret: fresh.clientSecret },
        [ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_RES],
      );
      await session.request(
        ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_REQ,
        { ctidTraderAccountId: fresh.accountId, accessToken: fresh.creds.accessToken },
        [ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_RES],
      );
      const payload: Record<string, unknown> = {
        ctidTraderAccountId: fresh.accountId,
        orderId,
      };
      if (Number.isFinite(Number(input.limitPrice)) && Number(input.limitPrice) > 0) {
        payload.limitPrice = Number(input.limitPrice);
      }
      if (Number.isFinite(Number(input.stopPrice)) && Number(input.stopPrice) > 0) {
        payload.stopPrice = Number(input.stopPrice);
      }
      if (Number.isFinite(Number(input.stopLoss)) && Number(input.stopLoss) > 0) {
        payload.stopLoss = Number(input.stopLoss);
      }
      if (Number.isFinite(Number(input.takeProfit)) && Number(input.takeProfit) > 0) {
        payload.takeProfit = Number(input.takeProfit);
      }
      const res = await session.request(ProtoOAPayloadType.PROTO_OA_AMEND_ORDER_REQ, payload, [
        ProtoOAPayloadType.PROTO_OA_EXECUTION_EVENT,
      ]);
      const rejection = getCTraderExecutionRejectionError(res.payload);
      if (rejection) throw new Error(rejection);
    });
    return { status: 200, body: { ok: true, message: `Modified cTrader order #${orderId}.` } };
  } catch (err) {
    return {
      status: 400,
      body: { ok: false, error: err instanceof Error ? err.message : 'Failed to modify cTrader order.' },
    };
  }
}

export async function cancelCTraderOrder(
  env: WorkerEnv,
  userId: string,
  orderIdRaw: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
  transportFactory?: CTraderRpcTransportFactory,
): Promise<{ status: number; body: { ok: boolean; message?: string; error?: string } }> {
  const orderId = Number(orderIdRaw);
  if (!Number.isFinite(orderId) || orderId <= 0) {
    return { status: 400, body: { ok: false, error: 'Valid numeric orderId is required.' } };
  }
  const fresh = await ensureFreshCTraderSessionCreds(env, userId, fetchFn);
  if (!fresh.ok) {
    return { status: fresh.status, body: { ok: false, error: fresh.error } };
  }
  const guard = assertCTraderTradingAllowed(fresh.creds);
  if (!guard.ok) {
    return { status: guard.status, body: { ok: false, error: guard.error } };
  }
  try {
    await withCTraderRpcSession(fresh.environment, transportFactory, async (session) => {
      await session.request(
        ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_REQ,
        { clientId: fresh.clientId, clientSecret: fresh.clientSecret },
        [ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_RES],
      );
      await session.request(
        ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_REQ,
        { ctidTraderAccountId: fresh.accountId, accessToken: fresh.creds.accessToken },
        [ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_RES],
      );
      const res = await session.request(
        ProtoOAPayloadType.PROTO_OA_CANCEL_ORDER_REQ,
        { ctidTraderAccountId: fresh.accountId, orderId },
        [ProtoOAPayloadType.PROTO_OA_EXECUTION_EVENT],
      );
      const rejection = getCTraderExecutionRejectionError(res.payload);
      if (rejection) throw new Error(rejection);
    });
    return { status: 200, body: { ok: true, message: `Cancelled cTrader order #${orderId}.` } };
  } catch (err) {
    return {
      status: 400,
      body: { ok: false, error: err instanceof Error ? err.message : 'Failed to cancel cTrader order.' },
    };
  }
}

export async function amendCTraderPositionSlTp(
  env: WorkerEnv,
  userId: string,
  input: { positionId: string; stopLoss?: number | null; takeProfit?: number | null },
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
  transportFactory?: CTraderRpcTransportFactory,
): Promise<{ status: number; body: { ok: boolean; message?: string; error?: string } }> {
  const positionId = Number(input.positionId);
  if (!Number.isFinite(positionId) || positionId <= 0) {
    return { status: 400, body: { ok: false, error: 'Valid numeric positionId is required.' } };
  }
  const fresh = await ensureFreshCTraderSessionCreds(env, userId, fetchFn);
  if (!fresh.ok) {
    return { status: fresh.status, body: { ok: false, error: fresh.error } };
  }
  const guard = assertCTraderTradingAllowed(fresh.creds);
  if (!guard.ok) {
    return { status: guard.status, body: { ok: false, error: guard.error } };
  }
  try {
    await withCTraderRpcSession(fresh.environment, transportFactory, async (session) => {
      await session.request(
        ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_REQ,
        { clientId: fresh.clientId, clientSecret: fresh.clientSecret },
        [ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_RES],
      );
      await session.request(
        ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_REQ,
        { ctidTraderAccountId: fresh.accountId, accessToken: fresh.creds.accessToken },
        [ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_RES],
      );
      const payload: Record<string, unknown> = {
        ctidTraderAccountId: fresh.accountId,
        positionId,
      };
      if (input.stopLoss !== undefined && input.stopLoss !== null && Number(input.stopLoss) > 0) {
        payload.stopLoss = Number(input.stopLoss);
      }
      if (input.takeProfit !== undefined && input.takeProfit !== null && Number(input.takeProfit) > 0) {
        payload.takeProfit = Number(input.takeProfit);
      }
      const res = await session.request(ProtoOAPayloadType.PROTO_OA_AMEND_POSITION_SLTP_REQ, payload, [
        ProtoOAPayloadType.PROTO_OA_EXECUTION_EVENT,
      ]);
      const rejection = getCTraderExecutionRejectionError(res.payload);
      if (rejection) throw new Error(rejection);
    });
    return { status: 200, body: { ok: true, message: `Updated SL/TP on cTrader position #${positionId}.` } };
  } catch (err) {
    return {
      status: 400,
      body: { ok: false, error: err instanceof Error ? err.message : 'Failed to update position SL/TP.' },
    };
  }
}

export async function closeCTraderPosition(
  env: WorkerEnv,
  userId: string,
  input: { positionId: string; volumeCents?: number },
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
  transportFactory?: CTraderRpcTransportFactory,
): Promise<{ status: number; body: { ok: boolean; message?: string; error?: string } }> {
  const positionId = Number(input.positionId);
  if (!Number.isFinite(positionId) || positionId <= 0) {
    return { status: 400, body: { ok: false, error: 'Valid numeric positionId is required.' } };
  }
  const fresh = await ensureFreshCTraderSessionCreds(env, userId, fetchFn);
  if (!fresh.ok) {
    return { status: fresh.status, body: { ok: false, error: fresh.error } };
  }
  const guard = assertCTraderTradingAllowed(fresh.creds);
  if (!guard.ok) {
    return { status: guard.status, body: { ok: false, error: guard.error } };
  }
  try {
    await withCTraderRpcSession(fresh.environment, transportFactory, async (session) => {
      await session.request(
        ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_REQ,
        { clientId: fresh.clientId, clientSecret: fresh.clientSecret },
        [ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_RES],
      );
      await session.request(
        ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_REQ,
        { ctidTraderAccountId: fresh.accountId, accessToken: fresh.creds.accessToken },
        [ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_RES],
      );

      let volumeCents =
        Number.isFinite(Number(input.volumeCents)) && Number(input.volumeCents) > 0
          ? Math.round(Number(input.volumeCents))
          : 0;

      if (!volumeCents) {
        const recRes = await session.request(
          ProtoOAPayloadType.PROTO_OA_RECONCILE_REQ,
          { ctidTraderAccountId: fresh.accountId },
          [ProtoOAPayloadType.PROTO_OA_RECONCILE_RES],
        );
        const list = Array.isArray(recRes.payload.position)
          ? (recRes.payload.position as Array<Record<string, unknown>>)
          : [];
        const match = list.find((p) => Number(p.positionId) === positionId);
        const td = (match?.tradeData || {}) as Record<string, unknown>;
        volumeCents = Number(td.volume ?? match?.volume ?? 0);
        if (!Number.isFinite(volumeCents) || volumeCents <= 0) {
          throw new Error(`Open cTrader position #${positionId} not found.`);
        }
      }

      const res = await session.request(
        ProtoOAPayloadType.PROTO_OA_CLOSE_POSITION_REQ,
        {
          ctidTraderAccountId: fresh.accountId,
          positionId,
          volume: volumeCents,
        },
        [ProtoOAPayloadType.PROTO_OA_EXECUTION_EVENT],
      );
      const rejection = getCTraderExecutionRejectionError(res.payload);
      if (rejection) throw new Error(rejection);
    });
    return { status: 200, body: { ok: true, message: `Closed cTrader position #${positionId}.` } };
  } catch (err) {
    return {
      status: 400,
      body: { ok: false, error: err instanceof Error ? err.message : 'Failed to close cTrader position.' },
    };
  }
}
