import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export interface Mt5AccountSnapshot {
  login: string;
  server: string;
  broker: string;
  name: string;
  currency: string;
  balance: number;
  equity: number;
  margin: number;
  freeMargin: number;
  marginLevel: number;
  profit: number;
  leverage: number;
  tradeMode: 'REAL' | 'DEMO' | 'CONTEST' | string;
  tradeAllowed: boolean;
}

export interface Mt5QuoteSnapshot {
  symbol: string;
  brokerSymbol: string;
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  digits: number;
  timeMs: number;
}

export interface Mt5PositionSnapshot {
  ticket: string;
  symbol: string;
  brokerSymbol: string;
  side: 'BUY' | 'SELL';
  volume: number;
  openPrice: number;
  currentPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  profit: number;
  swap: number;
  commission: number;
  magic: number;
  comment: string;
  openTimeMs: number;
}

export interface Mt5OrderSnapshot {
  ticket: string;
  symbol: string;
  brokerSymbol: string;
  side: 'BUY' | 'SELL';
  orderType: 'LIMIT' | 'STOP' | string;
  volume: number;
  price: number;
  stopLoss: number | null;
  takeProfit: number | null;
  magic: number;
  comment: string;
  createdAtMs: number;
}

export interface Mt5BridgeCandle {
  openTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isComplete: boolean;
}

export interface Mt5LocalBridgeStatus {
  running: boolean;
  host: string;
  port: number | null;
  baseUrl: string | null;
  tokenPreview: string | null;
  allowLiveOrders: boolean;
  eaOnline: boolean;
  eaVersion: string | null;
  lastHeartbeatMs: number | null;
  heartbeatCount: number;
  account: Mt5AccountSnapshot | null;
  positionsCount: number;
  ordersCount: number;
  quotesCount: number;
  watchedSymbols: string[];
}

export interface Mt5TerminalFolderInfo {
  terminalHash: string;
  originPath: string;
  expertsDir: string;
  installedEaPath: string;
  alreadyInstalled: boolean;
}

export interface Mt5QueuedCommand {
  id: string;
  action:
    | 'PLACE_ORDER'
    | 'MODIFY_ORDER'
    | 'CANCEL_ORDER'
    | 'MODIFY_POSITION_SLTP'
    | 'CLOSE_POSITION'
    | 'GET_CANDLES'
    | 'GET_QUOTE';
  symbol?: string;
  side?: 'BUY' | 'SELL';
  orderType?: 'MARKET' | 'LIMIT' | 'STOP';
  qty?: number;
  volume?: number;
  price?: number;
  stopLoss?: number;
  takeProfit?: number;
  ticket?: string;
  clientOrderId?: string;
  timeframe?: string;
  limit?: number;
  endTimeMs?: number;
}

interface PendingCommandRecord {
  command: Mt5QueuedCommand;
  dispatched: boolean;
  createdAtMs: number;
  timer: ReturnType<typeof setTimeout>;
  resolve: (ack: Mt5CommandAckPayload) => void;
  reject: (err: Error) => void;
}

interface Mt5CommandAckPayload {
  commandId: string;
  ok: boolean;
  retcode: number;
  message: string;
  ticket?: string;
  deal?: string;
  price?: number;
  symbol?: string;
  brokerSymbol?: string;
  timeframe?: string;
  digits?: number;
  candles?: unknown[];
  quote?: Record<string, unknown>;
}

const DEFAULT_PORT = 41939;
const EA_ONLINE_STALE_MS = 12_000;
const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MB cap for candle batch acks
const MAX_WATCH_SYMBOLS = 40;
const CANDLE_CACHE_TTL_MS = 2_000;
const MAX_CANDLE_CACHE_ENTRIES = 50;
const MAX_PENDING_COMMANDS = 64;
const ORDER_IDEMPOTENCY_TTL_MS = 5_000;

function normalizeSymbolKey(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/^[A-Z0-9_-]+:/, '')
    .replace(/[^A-Z0-9._-]/g, '')
    .slice(0, 32);
}

function timingSafeTokenMatch(expected: string, provided: string): boolean {
  if (!expected || !provided) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function maskToken(token: string): string {
  if (!token) return '';
  if (token.length <= 10) return '****';
  return `${token.slice(0, 8)}...${token.slice(-4)}`;
}

function isAllowedLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  const clean = hostHeader.trim().toLowerCase();
  return (
    clean === '127.0.0.1' ||
    clean.startsWith('127.0.0.1:') ||
    clean === 'localhost' ||
    clean.startsWith('localhost:') ||
    clean === '[::1]' ||
    clean.startsWith('[::1]:')
  );
}

function parseFinite(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function parseOptionalPositive(val: unknown): number | null {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export class Mt5LocalBridgeServer {
  private server: http.Server | null = null;
  private boundPort: number | null = null;
  private token: string;
  private allowLiveOrders: boolean;
  private commandTimeoutMs: number;
  private onEaOnlineChanged: ((online: boolean, account: Mt5AccountSnapshot | null) => void) | null = null;

  private eaVersion: string | null = null;
  private lastHeartbeatMs: number | null = null;
  private heartbeatCount = 0;
  private account: Mt5AccountSnapshot | null = null;
  private readonly quotes = new Map<string, Mt5QuoteSnapshot>();
  private positions: Mt5PositionSnapshot[] = [];
  private orders: Mt5OrderSnapshot[] = [];
  private readonly watchedSymbols = new Set<string>([
    'XAUUSD',
    'EURUSD',
    'GBPUSD',
    'USDJPY',
    'USOIL',
  ]);
  private readonly pendingCommands = new Map<string, PendingCommandRecord>();
  private readonly candleCache = new Map<
    string,
    { cachedAtMs: number; symbol: string; digits: number; candles: Mt5BridgeCandle[] }
  >();
  private readonly recentClientOrderResults = new Map<
    string,
    { savedAtMs: number; status: number; payload: Record<string, unknown> }
  >();

  constructor(opts?: {
    token?: string;
    allowLiveOrders?: boolean;
    commandTimeoutMs?: number;
  }) {
    this.token = (opts?.token || '').trim() || `ivmt5_${crypto.randomBytes(24).toString('hex')}`;
    this.allowLiveOrders = opts?.allowLiveOrders ?? true;
    this.commandTimeoutMs = Math.max(1500, Math.min(30_000, opts?.commandTimeoutMs ?? 9000));
  }

  public getToken(): string {
    return this.token;
  }

  public setToken(nextToken: string): void {
    const clean = String(nextToken || '').trim();
    if (clean.length >= 16) {
      this.token = clean;
    }
  }

  public rotateToken(): string {
    this.token = `ivmt5_${crypto.randomBytes(24).toString('hex')}`;
    return this.token;
  }

  public setAllowLiveOrders(allowed: boolean): void {
    this.allowLiveOrders = Boolean(allowed);
  }

  public setOnEaOnlineChanged(
    listener: ((online: boolean, account: Mt5AccountSnapshot | null) => void) | null,
  ): void {
    this.onEaOnlineChanged = listener;
  }

  public isRunning(): boolean {
    return this.server !== null && this.boundPort !== null;
  }

  public isEaOnline(nowMs = Date.now()): boolean {
    return this.lastHeartbeatMs !== null && nowMs - this.lastHeartbeatMs <= EA_ONLINE_STALE_MS;
  }

  public getStatus(): Mt5LocalBridgeStatus {
    const running = this.isRunning();
    return {
      running,
      host: '127.0.0.1',
      port: this.boundPort,
      baseUrl: running && this.boundPort ? `http://127.0.0.1:${this.boundPort}` : null,
      tokenPreview: running ? maskToken(this.token) : null,
      allowLiveOrders: this.allowLiveOrders,
      eaOnline: this.isEaOnline(),
      eaVersion: this.eaVersion,
      lastHeartbeatMs: this.lastHeartbeatMs,
      heartbeatCount: this.heartbeatCount,
      account: this.account ? { ...this.account } : null,
      positionsCount: this.positions.length,
      ordersCount: this.orders.length,
      quotesCount: this.quotes.size,
      watchedSymbols: Array.from(this.watchedSymbols),
    };
  }

  public getSnapshot() {
    return {
      ok: true,
      running: this.isRunning(),
      eaOnline: this.isEaOnline(),
      lastHeartbeatMs: this.lastHeartbeatMs,
      allowLiveOrders: this.allowLiveOrders,
      account: this.account ? { ...this.account } : null,
      positions: this.positions.map((p) => ({ ...p })),
      orders: this.orders.map((o) => ({ ...o })),
      quotes: Array.from(this.quotes.values()).map((q) => ({ ...q })),
    };
  }

  public getCachedQuote(symbol: string): Mt5QuoteSnapshot | null {
    const key = normalizeSymbolKey(symbol);
    if (!key) return null;
    if (this.watchedSymbols.size < MAX_WATCH_SYMBOLS) {
      this.watchedSymbols.add(key);
    }
    return this.quotes.get(key) ?? null;
  }

  public async start(preferredPort = DEFAULT_PORT): Promise<Mt5LocalBridgeStatus> {
    if (this.server && this.boundPort !== null) {
      return this.getStatus();
    }

    const listenOnPort = (portToTry: number): Promise<number> =>
      new Promise<number>((resolve, reject) => {
        const srv = http.createServer((req, res) => {
          void this.handleHttpRequest(req, res);
        });
        srv.keepAliveTimeout = 15_000;
        srv.headersTimeout = 10_000;
        const onErr = (err: NodeJS.ErrnoException) => {
          srv.close();
          reject(err);
        };
        srv.once('error', onErr);
        srv.listen(portToTry, '127.0.0.1', () => {
          srv.removeListener('error', onErr);
          const addr = srv.address();
          const actualPort = typeof addr === 'object' && addr ? addr.port : portToTry;
          this.server = srv;
          this.boundPort = actualPort;
          resolve(actualPort);
        });
      });

    try {
      await listenOnPort(preferredPort);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'EADDRINUSE' && preferredPort !== 0) {
        await listenOnPort(0);
      } else {
        throw err;
      }
    }
    return this.getStatus();
  }

  public async stop(): Promise<void> {
    for (const [id, rec] of this.pendingCommands.entries()) {
      clearTimeout(rec.timer);
      rec.reject(new Error('MT5 Local Bridge stopped before EA acknowledged command.'));
      this.pendingCommands.delete(id);
    }
    const srv = this.server;
    this.server = null;
    this.boundPort = null;
    if (!srv) return;
    await new Promise<void>((resolve) => {
      try {
        srv.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }

  public enqueueCommand(
    commandInput: Omit<Mt5QueuedCommand, 'id'>,
    timeoutMs = this.commandTimeoutMs,
  ): Promise<Mt5CommandAckPayload> {
    if (!this.isEaOnline()) {
      return Promise.reject(
        new Error(
          'MetaTrader 5 EA is offline. Attach TradingIceberg_MT5_Bridge.mq5 to any chart in MT5 and enable WebRequest.',
        ),
      );
    }
    if (this.pendingCommands.size >= MAX_PENDING_COMMANDS) {
      return Promise.reject(new Error('QUEUE_FULL: Too many pending MT5 bridge commands.'));
    }

    const id = `cmd_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const command: Mt5QueuedCommand = { ...commandInput, id };

    return new Promise<Mt5CommandAckPayload>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCommands.delete(id);
        reject(new Error(`MT5 EA timed out waiting for ${command.action} acknowledgement.`));
      }, timeoutMs);
      if (typeof (timer as { unref?: () => void }).unref === 'function') {
        (timer as { unref: () => void }).unref();
      }
      this.pendingCommands.set(id, {
        command,
        dispatched: false,
        createdAtMs: Date.now(),
        timer,
        resolve,
        reject,
      });
    });
  }

  public async requestCandles(
    symbol: string,
    timeframe = '15m',
    limit = 300,
    endTimeMs?: number,
  ): Promise<{ ok: boolean; symbol: string; digits: number; candles: Mt5BridgeCandle[]; error?: string }> {
    const cleanSym = normalizeSymbolKey(symbol);
    const cleanTf = String(timeframe || '15m').trim() || '15m';
    const safeLimit = Math.max(10, Math.min(1000, Math.round(Number(limit) || 300)));
    const safeEndMs =
      typeof endTimeMs === 'number' && Number.isFinite(endTimeMs) && endTimeMs > 0
        ? Math.floor(endTimeMs)
        : undefined;
    if (!cleanSym) {
      return { ok: false, symbol: '', digits: 5, candles: [], error: 'Symbol is required.' };
    }
    if (this.watchedSymbols.size < MAX_WATCH_SYMBOLS) {
      this.watchedSymbols.add(cleanSym);
    }

    const nowMs = Date.now();
    const cacheKey = `${cleanSym}::${cleanTf}::${safeLimit}::${safeEndMs ?? 0}`;
    const cached = this.candleCache.get(cacheKey);
    if (cached && nowMs - cached.cachedAtMs < CANDLE_CACHE_TTL_MS) {
      return { ok: true, symbol: cached.symbol, digits: cached.digits, candles: cached.candles };
    }

    try {
      const ack = await this.enqueueCommand({
        action: 'GET_CANDLES',
        symbol: cleanSym,
        timeframe: cleanTf,
        limit: safeLimit,
        ...(safeEndMs ? { endTimeMs: safeEndMs } : {}),
      });
      if (!ack.ok) {
        return {
          ok: false,
          symbol: cleanSym,
          digits: 5,
          candles: [],
          error: ack.message || 'MT5 EA failed to fetch candles.',
        };
      }
      const rawBars = Array.isArray(ack.candles) ? ack.candles : [];
      const candles: Mt5BridgeCandle[] = [];
      for (let i = 0; i < rawBars.length; i += 1) {
        const row = rawBars[i];
        if (Array.isArray(row) && row.length >= 5) {
          const openTimeMs = parseFinite(row[0], 0);
          const open = parseFinite(row[1], 0);
          const high = parseFinite(row[2], 0);
          const low = parseFinite(row[3], 0);
          const close = parseFinite(row[4], 0);
          const volume = parseFinite(row[5], 0);
          if (openTimeMs > 0 && close > 0) {
            candles.push({
              openTimeMs,
              open,
              high,
              low,
              close,
              volume,
              isComplete: safeEndMs ? true : i < rawBars.length - 1,
            });
          }
        }
      }
      candles.sort((a, b) => a.openTimeMs - b.openTimeMs);
      const digits = Math.max(0, Math.min(8, Math.round(parseFinite(ack.digits, 5))));
      // Evict stale or excess candle cache entries to bound memory
      if (this.candleCache.size >= MAX_CANDLE_CACHE_ENTRIES) {
        for (const [k, v] of this.candleCache.entries()) {
          if (nowMs - v.cachedAtMs >= CANDLE_CACHE_TTL_MS || this.candleCache.size >= MAX_CANDLE_CACHE_ENTRIES) {
            this.candleCache.delete(k);
          }
        }
      }
      this.candleCache.set(cacheKey, {
        cachedAtMs: Date.now(),
        symbol: ack.symbol || cleanSym,
        digits,
        candles,
      });
      return { ok: true, symbol: ack.symbol || cleanSym, digits, candles };
    } catch (err) {
      return {
        ok: false,
        symbol: cleanSym,
        digits: 5,
        candles: [],
        error: err instanceof Error ? err.message : 'MT5 candles request failed.',
      };
    }
  }

  public async amendPositionSlTp(params: {
    ticket: string;
    stopLoss?: number | null;
    takeProfit?: number | null;
  }): Promise<{ ok: boolean; ticket: string; message: string; code?: string }> {
    if (!this.allowLiveOrders) {
      return {
        ok: false,
        ticket: params.ticket,
        code: 'READ_ONLY_DATA_MODE',
        message: 'MT5 Local Bridge is in Data Feed Only mode. Switch to Live Trading or Both to modify SL/TP.',
      };
    }
    const cleanTicket = String(params.ticket || '').trim();
    if (!cleanTicket) {
      return { ok: false, ticket: '', message: 'Position ticket is required.' };
    }
    try {
      const cmdPayload: Omit<Mt5QueuedCommand, 'id'> = {
        action: 'MODIFY_POSITION_SLTP',
        ticket: cleanTicket,
      };
      if (params.stopLoss !== undefined) {
        cmdPayload.stopLoss = params.stopLoss && params.stopLoss > 0 ? params.stopLoss : 0;
      }
      if (params.takeProfit !== undefined) {
        cmdPayload.takeProfit = params.takeProfit && params.takeProfit > 0 ? params.takeProfit : 0;
      }
      const ack = await this.enqueueCommand(cmdPayload);
      return {
        ok: ack.ok,
        ticket: cleanTicket,
        message: ack.message || (ack.ok ? 'Position SL/TP updated.' : 'Position SL/TP update rejected.'),
      };
    } catch (err) {
      return {
        ok: false,
        ticket: cleanTicket,
        message: err instanceof Error ? err.message : 'Position SL/TP update failed.',
      };
    }
  }

  public async closePosition(params: {
    ticket: string;
    volume?: number;
  }): Promise<{ ok: boolean; ticket: string; message: string; code?: string }> {
    if (!this.allowLiveOrders) {
      return {
        ok: false,
        ticket: params.ticket,
        code: 'READ_ONLY_DATA_MODE',
        message: 'MT5 Local Bridge is in Data Feed Only mode. Switch to Live Trading or Both to close positions.',
      };
    }
    const cleanTicket = String(params.ticket || '').trim();
    if (!cleanTicket) {
      return { ok: false, ticket: '', message: 'Position ticket is required.' };
    }
    try {
      const ack = await this.enqueueCommand({
        action: 'CLOSE_POSITION',
        ticket: cleanTicket,
        ...(params.volume && params.volume > 0 ? { volume: params.volume } : {}),
      });
      return {
        ok: ack.ok,
        ticket: cleanTicket,
        message: ack.message || (ack.ok ? 'Position closed.' : 'Position close rejected.'),
      };
    } catch (err) {
      return {
        ok: false,
        ticket: cleanTicket,
        message: err instanceof Error ? err.message : 'Position close failed.',
      };
    }
  }

  private writeJson(res: http.ServerResponse, status: number, payload: unknown): void {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
  }

  private readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_BODY_BYTES) {
          reject(new Error('PAYLOAD_TOO_LARGE'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (chunks.length === 0) {
          resolve({});
          return;
        }
        try {
          const text = Buffer.concat(chunks).toString('utf8').trim();
          if (!text) {
            resolve({});
            return;
          }
          const parsed = JSON.parse(text);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            resolve(parsed as Record<string, unknown>);
          } else {
            resolve({});
          }
        } catch {
          reject(new Error('INVALID_JSON'));
        }
      });
      req.on('error', (err) => reject(err));
    });
  }

  private isAuthorizedRequest(req: http.IncomingMessage): boolean {
    const authHeader = String(req.headers.authorization || '').trim();
    if (!authHeader.toLowerCase().startsWith('bearer ')) return false;
    const provided = authHeader.slice(7).trim();
    return timingSafeTokenMatch(this.token, provided);
  }

  private ingestHeartbeat(body: Record<string, unknown>): {
    ok: true;
    serverTimeMs: number;
    watchSymbols: string[];
    commands: Mt5QueuedCommand[];
  } {
    const nowMs = Date.now();
    const wasOnline = this.isEaOnline(nowMs);
    this.lastHeartbeatMs = nowMs;
    this.heartbeatCount += 1;
    if (typeof body.eaVersion === 'string' && body.eaVersion.trim()) {
      this.eaVersion = body.eaVersion.trim().slice(0, 32);
    }

    if (body.account && typeof body.account === 'object') {
      const a = body.account as Record<string, unknown>;
      this.account = {
        login: String(a.login || '').trim(),
        server: String(a.server || '').trim(),
        broker: String(a.broker || '').trim(),
        name: String(a.name || '').trim(),
        currency: String(a.currency || 'USD').trim().toUpperCase(),
        balance: parseFinite(a.balance, 0),
        equity: parseFinite(a.equity, 0),
        margin: parseFinite(a.margin, 0),
        freeMargin: parseFinite(a.freeMargin, 0),
        marginLevel: parseFinite(a.marginLevel, 0),
        profit: parseFinite(a.profit, 0),
        leverage: Math.max(1, Math.round(parseFinite(a.leverage, 100))),
        tradeMode: String(a.tradeMode || 'DEMO').toUpperCase(),
        tradeAllowed: Boolean(a.tradeAllowed),
      };
    }

    if (Array.isArray(body.quotes)) {
      for (const raw of body.quotes) {
        if (!raw || typeof raw !== 'object') continue;
        const q = raw as Record<string, unknown>;
        const sym = normalizeSymbolKey(q.symbol);
        if (!sym) continue;
        const bid = parseFinite(q.bid, 0);
        const ask = parseFinite(q.ask, 0);
        const mid = parseFinite(q.mid, bid > 0 && ask > 0 ? (bid + ask) * 0.5 : bid || ask);
        if (mid <= 0) continue;
        this.quotes.set(sym, {
          symbol: sym,
          brokerSymbol: String(q.brokerSymbol || sym).trim(),
          bid: bid > 0 ? bid : mid,
          ask: ask > 0 ? ask : mid,
          mid,
          spread: Math.max(0, parseFinite(q.spread, Math.max(0, ask - bid))),
          digits: Math.max(0, Math.min(8, Math.round(parseFinite(q.digits, 5)))),
          timeMs: parseFinite(q.timeMs, nowMs),
        });
      }
    }

    if (Array.isArray(body.positions)) {
      this.positions = body.positions
        .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
        .map((p) => ({
          ticket: String(p.ticket || p.id || '').trim(),
          symbol: normalizeSymbolKey(p.symbol),
          brokerSymbol: String(p.brokerSymbol || p.symbol || '').trim(),
          side: (String(p.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY') as 'BUY' | 'SELL',
          volume: Math.abs(parseFinite(p.volume ?? p.qty, 0)),
          openPrice: parseFinite(p.openPrice ?? p.avgPrice, 0),
          currentPrice: parseFinite(p.currentPrice ?? p.ltp, 0),
          stopLoss: parseOptionalPositive(p.stopLoss),
          takeProfit: parseOptionalPositive(p.takeProfit),
          profit: parseFinite(p.profit ?? p.unrealizedPnl, 0),
          swap: parseFinite(p.swap, 0),
          commission: parseFinite(p.commission, 0),
          magic: Math.round(parseFinite(p.magic, 0)),
          comment: String(p.comment || '').slice(0, 64),
          openTimeMs: parseFinite(p.openTimeMs, nowMs),
        }))
        .filter((p) => p.ticket.length > 0 && p.volume > 0);
    }

    if (Array.isArray(body.orders)) {
      this.orders = body.orders
        .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === 'object'))
        .map((o) => ({
          ticket: String(o.ticket || o.id || '').trim(),
          symbol: normalizeSymbolKey(o.symbol),
          brokerSymbol: String(o.brokerSymbol || o.symbol || '').trim(),
          side: (String(o.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY') as 'BUY' | 'SELL',
          orderType: String(o.orderType || 'LIMIT').toUpperCase(),
          volume: Math.abs(parseFinite(o.volume ?? o.qty, 0)),
          price: parseFinite(o.price, 0),
          stopLoss: parseOptionalPositive(o.stopLoss),
          takeProfit: parseOptionalPositive(o.takeProfit),
          magic: Math.round(parseFinite(o.magic, 0)),
          comment: String(o.comment || '').slice(0, 64),
          createdAtMs: parseFinite(o.createdAtMs, nowMs),
        }))
        .filter((o) => o.ticket.length > 0);
    }

    // Dispatch any queued commands that haven't been sent yet
    const commands: Mt5QueuedCommand[] = [];
    for (const rec of this.pendingCommands.values()) {
      if (!rec.dispatched) {
        rec.dispatched = true;
        commands.push(rec.command);
      }
    }

    if (!wasOnline && this.onEaOnlineChanged) {
      try {
        this.onEaOnlineChanged(true, this.account ? { ...this.account } : null);
      } catch {
        // Isolate listener error
      }
    }

    return {
      ok: true,
      serverTimeMs: nowMs,
      watchSymbols: Array.from(this.watchedSymbols),
      commands,
    };
  }

  private ingestAck(body: Record<string, unknown>): boolean {
    const commandId = String(body.commandId || '').trim();
    if (!commandId) return false;
    const pending = this.pendingCommands.get(commandId);
    if (!pending) return false;

    clearTimeout(pending.timer);
    this.pendingCommands.delete(commandId);

    const ack: Mt5CommandAckPayload = {
      commandId,
      ok: Boolean(body.ok),
      retcode: Math.round(parseFinite(body.retcode, 0)),
      message: String(body.message || '').trim(),
      ticket: body.ticket !== undefined ? String(body.ticket).trim() : undefined,
      deal: body.deal !== undefined ? String(body.deal).trim() : undefined,
      price: body.price !== undefined ? parseFinite(body.price, 0) : undefined,
      symbol: typeof body.symbol === 'string' ? normalizeSymbolKey(body.symbol) : undefined,
      brokerSymbol: typeof body.brokerSymbol === 'string' ? body.brokerSymbol.trim() : undefined,
      timeframe: typeof body.timeframe === 'string' ? body.timeframe.trim() : undefined,
      digits: body.digits !== undefined ? Math.round(parseFinite(body.digits, 5)) : undefined,
      candles: Array.isArray(body.candles) ? body.candles : undefined,
      quote: body.quote && typeof body.quote === 'object' ? (body.quote as Record<string, unknown>) : undefined,
    };

    if (ack.quote) {
      const q = ack.quote;
      const sym = normalizeSymbolKey(q.symbol);
      const bid = parseFinite(q.bid, 0);
      const ask = parseFinite(q.ask, 0);
      const mid = parseFinite(q.mid, bid > 0 && ask > 0 ? (bid + ask) * 0.5 : bid || ask);
      if (sym && mid > 0) {
        this.quotes.set(sym, {
          symbol: sym,
          brokerSymbol: String(q.brokerSymbol || sym).trim(),
          bid: bid > 0 ? bid : mid,
          ask: ask > 0 ? ask : mid,
          mid,
          spread: Math.max(0, parseFinite(q.spread, Math.max(0, ask - bid))),
          digits: Math.max(0, Math.min(8, Math.round(parseFinite(q.digits, 5)))),
          timeMs: parseFinite(q.timeMs, Date.now()),
        });
      }
    }

    pending.resolve(ack);
    return true;
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    if (!isAllowedLoopbackHostHeader(req.headers.host)) {
      this.writeJson(res, 403, { ok: false, error: 'Forbidden host header.' });
      return;
    }

    // Block cross-origin browser requests (browsers always attach Origin; MT5 WebRequest & Electron Main do not)
    if (req.headers.origin) {
      this.writeJson(res, 403, { ok: false, error: 'Cross-origin browser requests to MT5 Local Bridge are forbidden.' });
      return;
    }

    if (!this.isAuthorizedRequest(req)) {
      this.writeJson(res, 401, { ok: false, error: 'Unauthorized: invalid MT5 bridge Bearer token.' });
      return;
    }

    const method = (req.method || 'GET').toUpperCase();
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname.replace(/\/+$/, '') || '/';

    try {
      // --- EA Sync Endpoints ---
      if (method === 'POST' && pathname === '/ea/heartbeat') {
        const body = await this.readJsonBody(req);
        const result = this.ingestHeartbeat(body);
        this.writeJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/ea/ack') {
        const body = await this.readJsonBody(req);
        const matched = this.ingestAck(body);
        this.writeJson(res, 200, { ok: true, matched });
        return;
      }

      // --- Standard Execution & Data API (100% compatible with BrokerExecutionManager EXNESS) ---
      if (method === 'GET' && pathname === '/health') {
        this.writeJson(res, 200, {
          ok: true,
          bridge: 'insiderview-mt5-local',
          eaOnline: this.isEaOnline(),
          lastHeartbeatMs: this.lastHeartbeatMs,
          allowLiveOrders: this.allowLiveOrders,
          accountLogin: this.account?.login ?? null,
          server: this.account?.server ?? null,
        });
        return;
      }

      if (method === 'GET' && pathname === '/snapshot') {
        this.writeJson(res, 200, this.getSnapshot());
        return;
      }

      if (method === 'GET' && pathname === '/account') {
        if (!this.account) {
          this.writeJson(res, 503, {
            ok: false,
            error: 'Waiting for first heartbeat from MT5 EA (TradingIceberg_MT5_Bridge.mq5).',
          });
          return;
        }
        this.writeJson(res, 200, {
          ok: true,
          ...this.account,
          eaOnline: this.isEaOnline(),
          lastHeartbeatMs: this.lastHeartbeatMs,
        });
        return;
      }

      if (method === 'GET' && pathname === '/positions') {
        this.writeJson(res, 200, {
          ok: true,
          eaOnline: this.isEaOnline(),
          positions: this.positions.map((p) => ({
            id: p.ticket,
            ticket: p.ticket,
            symbol: p.symbol,
            brokerSymbol: p.brokerSymbol,
            side: p.side,
            qty: p.volume,
            volume: p.volume,
            avgPrice: p.openPrice,
            openPrice: p.openPrice,
            ltp: p.currentPrice,
            currentPrice: p.currentPrice,
            stopLoss: p.stopLoss,
            takeProfit: p.takeProfit,
            unrealizedPnl: p.profit,
            profit: p.profit,
            swap: p.swap,
            currency: this.account?.currency || 'USD',
            openTimeMs: p.openTimeMs,
          })),
        });
        return;
      }

      if (method === 'GET' && pathname === '/orders') {
        this.writeJson(res, 200, {
          ok: true,
          eaOnline: this.isEaOnline(),
          orders: this.orders.map((o) => ({
            id: o.ticket,
            orderId: o.ticket,
            ticket: o.ticket,
            symbol: o.symbol,
            brokerSymbol: o.brokerSymbol,
            side: o.side,
            orderType: o.orderType,
            qty: o.volume,
            volume: o.volume,
            price: o.price,
            stopLoss: o.stopLoss,
            takeProfit: o.takeProfit,
            status: 'OPEN',
            createdAtMs: o.createdAtMs,
          })),
        });
        return;
      }

      if (method === 'GET' && pathname === '/quote') {
        const sym = normalizeSymbolKey(urlObj.searchParams.get('symbol'));
        if (!sym) {
          this.writeJson(res, 400, { ok: false, error: 'Missing ?symbol query parameter.' });
          return;
        }
        if (this.watchedSymbols.size < MAX_WATCH_SYMBOLS) {
          this.watchedSymbols.add(sym);
        }
        const existing = this.quotes.get(sym);
        if (existing && Date.now() - existing.timeMs <= 15_000) {
          this.writeJson(res, 200, { ok: true, provider: 'MT5_LOCAL', quote: existing });
          return;
        }
        if (!this.isEaOnline()) {
          this.writeJson(res, 503, { ok: false, error: 'MT5 EA is offline.' });
          return;
        }
        const ack = await this.enqueueCommand({ action: 'GET_QUOTE', symbol: sym }, 5_000);
        const fresh = this.quotes.get(sym);
        if (ack.ok && fresh) {
          this.writeJson(res, 200, { ok: true, provider: 'MT5_LOCAL', quote: fresh });
          return;
        }
        this.writeJson(res, 404, { ok: false, error: ack.message || `Quote unavailable for ${sym}` });
        return;
      }

      if (method === 'GET' && pathname === '/candles') {
        const sym = normalizeSymbolKey(urlObj.searchParams.get('symbol'));
        const tf = (urlObj.searchParams.get('timeframe') || '15m').trim();
        const limit = Number(urlObj.searchParams.get('limit') || 300);
        const rawEnd = Number(urlObj.searchParams.get('endTimeMs') || 0);
        const result = await this.requestCandles(sym, tf, limit, rawEnd > 0 ? rawEnd : undefined);
        this.writeJson(res, result.ok ? 200 : this.isEaOnline() ? 400 : 503, result);
        return;
      }

      // --- Trade Mutation Endpoints (require allowLiveOrders === true + EA online) ---
      if (method === 'POST' && pathname === '/orders') {
        if (!this.allowLiveOrders) {
          this.writeJson(res, 403, {
            ok: false,
            code: 'READ_ONLY_DATA_MODE',
            error: 'MT5 Local Bridge is connected in Data Feed Only mode. Switch to Live Trading or Both to place orders.',
          });
          return;
        }
        const body = await this.readJsonBody(req);
        const symbol = normalizeSymbolKey(body.symbol);
        const side = String(body.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
        const rawType = String(body.orderType || 'MARKET').toUpperCase();
        const orderType: 'MARKET' | 'LIMIT' | 'STOP' =
          rawType === 'LIMIT' || rawType === 'STOP' ? rawType : 'MARKET';
        const qty = parseFinite(body.qty ?? body.volume, 0);
        if (!symbol || qty <= 0) {
          this.writeJson(res, 400, { ok: false, error: 'symbol and positive qty (lots) are required.' });
          return;
        }
        const price = parseOptionalPositive(body.price) ?? 0;
        if (orderType !== 'MARKET' && price <= 0) {
          this.writeJson(res, 400, { ok: false, error: `${orderType} order requires a positive price.` });
          return;
        }
        const clientOrderId = String(body.client_order_id || body.clientOrderId || '').trim().slice(0, 32);
        const nowMs = Date.now();
        for (const [k, v] of this.recentClientOrderResults.entries()) {
          if (nowMs - v.savedAtMs > ORDER_IDEMPOTENCY_TTL_MS) this.recentClientOrderResults.delete(k);
        }
        if (clientOrderId && this.recentClientOrderResults.has(clientOrderId)) {
          const prev = this.recentClientOrderResults.get(clientOrderId)!;
          this.writeJson(res, prev.status, { ...prev.payload, deduplicated: true });
          return;
        }
        const ack = await this.enqueueCommand({
          action: 'PLACE_ORDER',
          symbol,
          side,
          orderType,
          qty,
          price,
          stopLoss: parseOptionalPositive(body.stopLoss) ?? 0,
          takeProfit: parseOptionalPositive(body.takeProfit) ?? 0,
          clientOrderId,
        });
        if (!ack.ok) {
          const errPayload = {
            ok: false,
            retcode: ack.retcode,
            error: ack.message || `MT5 rejected order (retcode ${ack.retcode})`,
          };
          if (clientOrderId) {
            this.recentClientOrderResults.set(clientOrderId, { savedAtMs: Date.now(), status: 400, payload: errPayload });
          }
          this.writeJson(res, 400, errPayload);
          return;
        }
        const okPayload = {
          ok: true,
          id: ack.ticket || ack.deal || ack.commandId,
          orderId: ack.ticket || ack.deal || ack.commandId,
          deal: ack.deal,
          price: ack.price,
          retcode: ack.retcode,
          message: ack.message || 'Order executed in MT5.',
        };
        if (clientOrderId) {
          this.recentClientOrderResults.set(clientOrderId, { savedAtMs: Date.now(), status: 200, payload: okPayload });
        }
        this.writeJson(res, 200, okPayload);
        return;
      }

      const orderMatch = /^\/orders\/([^/]+)$/.exec(pathname);
      if (orderMatch && (method === 'PATCH' || method === 'PUT')) {
        if (!this.allowLiveOrders) {
          this.writeJson(res, 403, {
            ok: false,
            code: 'READ_ONLY_DATA_MODE',
            error: 'MT5 Local Bridge is in Data Feed Only mode.',
          });
          return;
        }
        const ticket = decodeURIComponent(orderMatch[1]).trim();
        const body = await this.readJsonBody(req);
        const modCmd: Omit<Mt5QueuedCommand, 'id'> = {
          action: 'MODIFY_ORDER',
          ticket,
        };
        if ('price' in body) modCmd.price = parseOptionalPositive(body.price) ?? 0;
        if ('stopLoss' in body) modCmd.stopLoss = parseOptionalPositive(body.stopLoss) ?? 0;
        if ('takeProfit' in body) modCmd.takeProfit = parseOptionalPositive(body.takeProfit) ?? 0;
        const ack = await this.enqueueCommand(modCmd);
        this.writeJson(res, ack.ok ? 200 : 400, {
          ok: ack.ok,
          id: ticket,
          retcode: ack.retcode,
          message: ack.message || (ack.ok ? 'Order modified.' : 'Order modify failed.'),
        });
        return;
      }

      if (orderMatch && method === 'DELETE') {
        if (!this.allowLiveOrders) {
          this.writeJson(res, 403, {
            ok: false,
            code: 'READ_ONLY_DATA_MODE',
            error: 'MT5 Local Bridge is in Data Feed Only mode.',
          });
          return;
        }
        const ticket = decodeURIComponent(orderMatch[1]).trim();
        const ack = await this.enqueueCommand({
          action: 'CANCEL_ORDER',
          ticket,
        });
        this.writeJson(res, ack.ok ? 200 : 400, {
          ok: ack.ok,
          id: ticket,
          retcode: ack.retcode,
          message: ack.message || (ack.ok ? 'Order cancelled.' : 'Order cancel failed.'),
        });
        return;
      }

      const posSltpMatch = /^\/positions\/([^/]+)\/sltp$/.exec(pathname);
      if (posSltpMatch && (method === 'PUT' || method === 'PATCH')) {
        const ticket = decodeURIComponent(posSltpMatch[1]).trim();
        const body = await this.readJsonBody(req);
        const result = await this.amendPositionSlTp({
          ticket,
          ...('stopLoss' in body ? { stopLoss: parseOptionalPositive(body.stopLoss) } : {}),
          ...('takeProfit' in body ? { takeProfit: parseOptionalPositive(body.takeProfit) } : {}),
        });
        this.writeJson(
          res,
          result.ok ? 200 : result.code === 'READ_ONLY_DATA_MODE' ? 403 : 400,
          result,
        );
        return;
      }

      const posCloseMatch = /^\/positions\/([^/]+)\/close$/.exec(pathname);
      if (posCloseMatch && method === 'POST') {
        const ticket = decodeURIComponent(posCloseMatch[1]).trim();
        const body = await this.readJsonBody(req);
        const result = await this.closePosition({
          ticket,
          volume: parseOptionalPositive(body.volume ?? body.qty) ?? undefined,
        });
        this.writeJson(
          res,
          result.ok ? 200 : result.code === 'READ_ONLY_DATA_MODE' ? 403 : 400,
          result,
        );
        return;
      }

      this.writeJson(res, 404, { ok: false, error: `Unknown MT5 bridge endpoint: ${method} ${pathname}` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'PAYLOAD_TOO_LARGE') {
        this.writeJson(res, 413, { ok: false, error: 'Request payload exceeds 2 MB limit.' });
        return;
      }
      if (msg === 'INVALID_JSON') {
        this.writeJson(res, 400, { ok: false, error: 'Malformed JSON body.' });
        return;
      }
      if (msg.startsWith('QUEUE_FULL')) {
        this.writeJson(res, 429, { ok: false, error: msg });
        return;
      }
      const isOffline = msg.toLowerCase().includes('offline') || msg.toLowerCase().includes('timed out');
      this.writeJson(res, isOffline ? 503 : 500, { ok: false, error: msg });
    }
  }
}

/**
 * Auto-detects installed MetaTrader 5 terminal data folders on Windows
 * (`%APPDATA%\MetaQuotes\Terminal\<32-hex>\MQL5\Experts`).
 */
export function detectMt5TerminalFolders(): Mt5TerminalFolderInfo[] {
  const results: Mt5TerminalFolderInfo[] = [];
  const appData =
    process.env.APPDATA ||
    (process.platform === 'win32' ? path.join(os.homedir(), 'AppData', 'Roaming') : '');
  if (!appData) return results;

  const terminalsRoot = path.join(appData, 'MetaQuotes', 'Terminal');
  if (!fs.existsSync(terminalsRoot)) return results;

  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(terminalsRoot, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (!/^[A-F0-9]{16,64}$/i.test(entry.name)) continue;
    const terminalDir = path.join(terminalsRoot, entry.name);
    const expertsDir = path.join(terminalDir, 'MQL5', 'Experts');
    if (!fs.existsSync(expertsDir)) continue;

    let originPath = terminalDir;
    try {
      const originTxt = path.join(terminalDir, 'origin.txt');
      if (fs.existsSync(originTxt)) {
        const buf = fs.readFileSync(originTxt);
        // MetaQuotes writes origin.txt in UTF-16LE with BOM
        const decoded =
          buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe
            ? buf.slice(2).toString('utf16le')
            : buf.toString('utf8');
        const cleaned = decoded.replace(/\0/g, '').trim();
        if (cleaned) originPath = cleaned;
      }
    } catch {
      // Fallback to terminalDir
    }

    const installedEaPath = path.join(expertsDir, 'TradingIceberg_MT5_Bridge.mq5');
    results.push({
      terminalHash: entry.name,
      originPath,
      expertsDir,
      installedEaPath,
      alreadyInstalled: fs.existsSync(installedEaPath),
    });
  }
  return results;
}

let sharedMt5LocalBridge: Mt5LocalBridgeServer | null = null;

export function getMt5LocalBridge(): Mt5LocalBridgeServer {
  if (!sharedMt5LocalBridge) {
    sharedMt5LocalBridge = new Mt5LocalBridgeServer();
  }
  return sharedMt5LocalBridge;
}
