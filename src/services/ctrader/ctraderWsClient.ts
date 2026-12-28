/**
 * Real-Time Spotware cTrader Open API JSON WebSocket Client
 *
 * Works across Desktop (Electron), Web PWA, and Mobile (Android Capacitor WebView)
 * for direct 24/7 Spot Quote (`2131`) & Execution Event (`2126`) streaming on
 * `wss://demo.ctraderapi.com:5036` and `wss://live.ctraderapi.com:5036`.
 */

import {
  ProtoOAPayloadType,
  buildCTraderJsonEnvelope,
  decodeCTraderSpotEvent,
  decodeCTraderTrendbar,
  mapInsiderviewTimeframeToCTraderPeriod,
  parseCTraderJsonEnvelope,
  resolveCTraderEndpoint,
  type CTraderAccountDescriptor,
  type CTraderDecodedCandle,
  type CTraderEnvironment,
  type CTraderJsonEnvelope,
  type CTraderRawTrendbar,
  type CTraderSpotQuote,
  type CTraderSymbolLite,
} from './ctraderProtocol';

export type CTraderWsState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed' | 'error';

export interface CTraderWebSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (ev: unknown) => void): void;
  removeEventListener?(type: 'open' | 'message' | 'close' | 'error', listener: (ev: unknown) => void): void;
}

export type CTraderWebSocketFactory = (url: string) => CTraderWebSocketLike;

interface PendingRequest {
  resolve: (envelope: CTraderJsonEnvelope<Record<string, unknown>>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  expectedPayloadType?: number;
}

export interface CTraderWsClientOptions {
  environment: CTraderEnvironment;
  heartbeatIntervalMs?: number;
  requestTimeoutMs?: number;
  maxReconnectAttempts?: number;
  webSocketFactory?: CTraderWebSocketFactory;
}

export class CTraderWsClient {
  private readonly wsUrl: string;
  private readonly heartbeatIntervalMs: number;
  private readonly requestTimeoutMs: number;
  private readonly maxReconnectAttempts: number;
  private readonly wsFactory: CTraderWebSocketFactory;

  private ws: CTraderWebSocketLike | null = null;
  private connectPromise: Promise<void> | null = null;
  private hadConnectedOnce = false;
  private state: CTraderWsState = 'idle';
  private explicitDisconnect = false;
  private reconnectAttempts = 0;
  private msgSeq = 0;

  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly symbolDigits = new Map<number, number>();

  private readonly spotListeners = new Set<(quote: CTraderSpotQuote) => void>();
  private readonly executionListeners = new Set<(event: Record<string, unknown>) => void>();
  private readonly errorListeners = new Set<(error: { errorCode: string; description: string }) => void>();
  private readonly stateListeners = new Set<(state: CTraderWsState) => void>();
  private readonly reconnectListeners = new Set<() => void>();

  constructor(options: CTraderWsClientOptions) {
    this.wsUrl = resolveCTraderEndpoint(options.environment).wsUrl;
    this.heartbeatIntervalMs = Math.max(5_000, options.heartbeatIntervalMs ?? 18_000);
    this.requestTimeoutMs = Math.max(1_000, options.requestTimeoutMs ?? 12_000);
    this.maxReconnectAttempts = Math.max(0, options.maxReconnectAttempts ?? 5);
    this.wsFactory =
      options.webSocketFactory ??
      ((url: string) => new WebSocket(url) as unknown as CTraderWebSocketLike);
  }

  getState(): CTraderWsState {
    return this.state;
  }

  setSymbolDigits(symbolId: number, digits: number): void {
    if (Number.isFinite(symbolId) && symbolId > 0 && Number.isFinite(digits)) {
      this.symbolDigits.set(symbolId, Math.max(0, Math.min(8, Math.floor(digits))));
    }
  }

  onSpot(listener: (quote: CTraderSpotQuote) => void): () => void {
    this.spotListeners.add(listener);
    return () => this.spotListeners.delete(listener);
  }

  onExecution(listener: (event: Record<string, unknown>) => void): () => void {
    this.executionListeners.add(listener);
    return () => this.executionListeners.delete(listener);
  }

  onError(listener: (error: { errorCode: string; description: string }) => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  onStateChange(listener: (state: CTraderWsState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  /**
   * Fires after an automatic reconnect succeeds so callers can re-authenticate
   * and re-subscribe active spot feeds without dropping ticks.
   */
  onReconnect(listener: () => void): () => void {
    this.reconnectListeners.add(listener);
    return () => this.reconnectListeners.delete(listener);
  }

  private setState(next: CTraderWsState): void {
    if (this.state === next) return;
    this.state = next;
    for (const cb of this.stateListeners) {
      try {
        cb(next);
      } catch {
        // Isolate subscriber exceptions
      }
    }
  }

  async connect(): Promise<void> {
    if (this.ws && this.ws.readyState === 1) return;
    if (this.connectPromise) return this.connectPromise;
    this.explicitDisconnect = false;
    this.clearReconnectTimer();
    const isReconnect = this.hadConnectedOnce && this.reconnectAttempts > 0;
    this.setState(isReconnect ? 'reconnecting' : 'connecting');

    this.connectPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      const ws = this.wsFactory(this.wsUrl);
      this.ws = ws;

      const openTimeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.connectPromise = null;
        this.setState('error');
        try {
          ws.close();
        } catch {
          // Ignore close failure
        }
        reject(new Error(`Timed out connecting to cTrader Open API (${this.wsUrl}).`));
      }, this.requestTimeoutMs);

      ws.addEventListener('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(openTimeout);
        this.connectPromise = null;
        const wasReconnect = this.hadConnectedOnce;
        this.hadConnectedOnce = true;
        this.reconnectAttempts = 0;
        this.setState('open');
        this.startHeartbeat();
        if (wasReconnect) {
          for (const cb of this.reconnectListeners) {
            try {
              cb();
            } catch {
              // Isolate subscriber errors
            }
          }
        }
        resolve();
      });

      ws.addEventListener('message', (ev) => {
        const raw = typeof ev === 'object' && ev !== null && 'data' in ev ? (ev as { data: unknown }).data : ev;
        if (typeof raw === 'string') {
          this.handleMessage(raw);
        }
      });

      ws.addEventListener('error', () => {
        if (!settled) {
          settled = true;
          clearTimeout(openTimeout);
          this.connectPromise = null;
          this.setState('error');
          reject(new Error(`cTrader Open API WebSocket error (${this.wsUrl}).`));
        }
      });

      ws.addEventListener('close', () => {
        clearTimeout(openTimeout);
        this.stopHeartbeat();
        this.rejectAllPending('cTrader WebSocket connection closed.');
        if (this.ws === ws) {
          this.ws = null;
        }
        if (!settled) {
          settled = true;
          this.connectPromise = null;
          reject(new Error('cTrader Open API WebSocket closed before opening.'));
        }
        if (this.explicitDisconnect) {
          this.setState('closed');
        } else {
          this.scheduleReconnect();
        }
      });
    });

    return this.connectPromise;
  }

  disconnect(): void {
    this.explicitDisconnect = true;
    this.connectPromise = null;
    this.hadConnectedOnce = false;
    this.clearReconnectTimer();
    this.stopHeartbeat();
    this.rejectAllPending('cTrader client disconnected.');
    if (this.ws) {
      try {
        this.ws.close(1000, 'client_disconnect');
      } catch {
        // Ignore close error
      }
      this.ws = null;
    }
    this.setState('closed');
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (!this.ws || this.ws.readyState !== 1) return;
      try {
        this.ws.send(buildCTraderJsonEnvelope(ProtoOAPayloadType.HEARTBEAT_EVENT, {}));
      } catch {
        // Heartbeat failure handled on close
      }
    }, this.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.explicitDisconnect || this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.setState('closed');
      return;
    }
    this.reconnectAttempts += 1;
    const delayMs = Math.min(30_000, 1_000 * 2 ** (this.reconnectAttempts - 1));
    this.setState('reconnecting');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect().catch(() => {
        // Handled by close/reconnect cycle
      });
    }, delayMs);
  }

  private rejectAllPending(reason: string): void {
    for (const [id, req] of this.pending.entries()) {
      clearTimeout(req.timer);
      req.reject(new Error(reason));
      this.pending.delete(id);
    }
  }

  private handleMessage(raw: string): void {
    const env = parseCTraderJsonEnvelope(raw);
    if (!env) return;

    if (env.payloadType === ProtoOAPayloadType.HEARTBEAT_EVENT) {
      return;
    }

    if (env.payloadType === ProtoOAPayloadType.PROTO_OA_SPOT_EVENT) {
      const symbolId = Number(env.payload.symbolId);
      const digits = this.symbolDigits.get(symbolId) ?? 5;
      const quote = decodeCTraderSpotEvent(
        env.payload as { symbolId?: number; bid?: number; ask?: number; timestamp?: number },
        digits,
      );
      if (quote) {
        for (const cb of this.spotListeners) {
          try {
            cb(quote);
          } catch {
            // Isolate listener error
          }
        }
      }
      return;
    }

    if (env.payloadType === ProtoOAPayloadType.PROTO_OA_EXECUTION_EVENT) {
      for (const cb of this.executionListeners) {
        try {
          cb(env.payload);
        } catch {
          // Isolate listener error
        }
      }
    }

    if (env.clientMsgId && this.pending.has(env.clientMsgId)) {
      const pending = this.pending.get(env.clientMsgId)!;
      this.pending.delete(env.clientMsgId);
      clearTimeout(pending.timer);
      if (
        env.payloadType === ProtoOAPayloadType.PROTO_OA_ERROR_RES ||
        env.payloadType === ProtoOAPayloadType.PROTO_OA_ORDER_ERROR_EVENT
      ) {
        const errorCode = String(env.payload.errorCode || 'CTRADER_ERROR');
        const description = String(env.payload.description || errorCode);
        pending.reject(new Error(`${errorCode}: ${description}`));
        return;
      }
      pending.resolve(env);
      return;
    }

    if (env.payloadType === ProtoOAPayloadType.PROTO_OA_ERROR_RES) {
      const errorCode = String(env.payload.errorCode || 'CTRADER_ERROR');
      const description = String(env.payload.description || errorCode);
      for (const cb of this.errorListeners) {
        try {
          cb({ errorCode, description });
        } catch {
          // Isolate listener error
        }
      }
    }
  }

  async sendRequest<TReq extends Record<string, unknown>>(
    payloadType: number,
    payload: TReq,
    expectedResponseType?: number,
  ): Promise<CTraderJsonEnvelope<Record<string, unknown>>> {
    if (!this.ws || this.ws.readyState !== 1) {
      throw new Error('cTrader WebSocket is not connected.');
    }

    this.msgSeq += 1;
    const clientMsgId = `iv_ct_${Date.now()}_${this.msgSeq}`;
    const wire = buildCTraderJsonEnvelope(payloadType, payload, clientMsgId);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(clientMsgId);
        reject(new Error(`cTrader request timed out (payloadType=${payloadType}).`));
      }, this.requestTimeoutMs);

      this.pending.set(clientMsgId, {
        resolve,
        reject,
        timer,
        expectedPayloadType: expectedResponseType,
      });

      try {
        this.ws!.send(wire);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(clientMsgId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async authenticateApplication(clientId: string, clientSecret: string): Promise<void> {
    await this.sendRequest(
      ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_REQ,
      { clientId, clientSecret },
      ProtoOAPayloadType.PROTO_OA_APPLICATION_AUTH_RES,
    );
  }

  async getAccountsByAccessToken(accessToken: string): Promise<CTraderAccountDescriptor[]> {
    const res = await this.sendRequest(
      ProtoOAPayloadType.PROTO_OA_GET_ACCOUNTS_BY_ACCESS_TOKEN_REQ,
      { accessToken },
      ProtoOAPayloadType.PROTO_OA_GET_ACCOUNTS_BY_ACCESS_TOKEN_RES,
    );
    const list = Array.isArray(res.payload.ctidTraderAccount) ? res.payload.ctidTraderAccount : [];
    return list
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
        };
      })
      .filter((x): x is CTraderAccountDescriptor => x !== null);
  }

  async authenticateAccount(ctidTraderAccountId: number, accessToken: string): Promise<void> {
    await this.sendRequest(
      ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_REQ,
      { ctidTraderAccountId, accessToken },
      ProtoOAPayloadType.PROTO_OA_ACCOUNT_AUTH_RES,
    );
  }

  async getSymbols(ctidTraderAccountId: number): Promise<CTraderSymbolLite[]> {
    const res = await this.sendRequest(
      ProtoOAPayloadType.PROTO_OA_SYMBOLS_LIST_REQ,
      { ctidTraderAccountId, includeArchivedSymbols: false },
      ProtoOAPayloadType.PROTO_OA_SYMBOLS_LIST_RES,
    );
    const list = Array.isArray(res.payload.symbol) ? res.payload.symbol : [];
    return list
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

  async getTrendbars(params: {
    ctidTraderAccountId: number;
    symbolId: number;
    timeframe: string;
    fromTimestamp: number;
    toTimestamp: number;
    count?: number;
    digits?: number;
  }): Promise<CTraderDecodedCandle[]> {
    const period = mapInsiderviewTimeframeToCTraderPeriod(params.timeframe);
    const res = await this.sendRequest(
      ProtoOAPayloadType.PROTO_OA_GET_TRENDBARS_REQ,
      {
        ctidTraderAccountId: params.ctidTraderAccountId,
        symbolId: params.symbolId,
        period: period.periodCode,
        fromTimestamp: Math.floor(params.fromTimestamp),
        toTimestamp: Math.floor(params.toTimestamp),
        ...(params.count ? { count: Math.min(2000, Math.max(1, Math.floor(params.count))) } : {}),
      },
      ProtoOAPayloadType.PROTO_OA_GET_TRENDBARS_RES,
    );
    const bars = Array.isArray(res.payload.trendbar) ? (res.payload.trendbar as CTraderRawTrendbar[]) : [];
    const digits = params.digits ?? this.symbolDigits.get(params.symbolId) ?? 5;
    return bars
      .map((bar, idx) => decodeCTraderTrendbar(bar, digits, idx < bars.length - 1))
      .filter((c): c is CTraderDecodedCandle => c !== null)
      .sort((a, b) => a.openTimeMs - b.openTimeMs);
  }

  async subscribeSpots(ctidTraderAccountId: number, symbolIds: number[]): Promise<void> {
    if (symbolIds.length === 0) return;
    await this.sendRequest(
      ProtoOAPayloadType.PROTO_OA_SUBSCRIBE_SPOTS_REQ,
      {
        ctidTraderAccountId,
        symbolId: symbolIds,
        subscribeToSpotTimestamp: true,
      },
      ProtoOAPayloadType.PROTO_OA_SUBSCRIBE_SPOTS_RES,
    );
  }

  async unsubscribeSpots(ctidTraderAccountId: number, symbolIds: number[]): Promise<void> {
    if (symbolIds.length === 0) return;
    await this.sendRequest(
      ProtoOAPayloadType.PROTO_OA_UNSUBSCRIBE_SPOTS_REQ,
      {
        ctidTraderAccountId,
        symbolId: symbolIds,
      },
      ProtoOAPayloadType.PROTO_OA_UNSUBSCRIBE_SPOTS_RES,
    );
  }
}
