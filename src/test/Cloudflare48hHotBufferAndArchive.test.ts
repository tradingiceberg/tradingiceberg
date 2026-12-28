import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import {
  getHotOhlcBufferStats,
  getOrRefreshHotOhlcBuffer,
  OHLC_HOT_RETENTION_MS,
  pruneExpiredOhlcBuffer,
} from '../../cloudflare/worker/src/ohlcBuffer';
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  WorkerEnv,
} from '../../cloudflare/worker/src/types';
import { archiveCloudHotBufferToLocalDb } from '../../electron/feeds/cloudflare-hot-buffer-sync';

function createInMemoryD1WithMigrations(): { db: D1DatabaseLike; writeCount: () => number; readCount: () => number } {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of ['0001_init.sql', '0002_ohlc_hot_buffer.sql']) {
    const sql = fs.readFileSync(
      path.resolve(process.cwd(), 'cloudflare/worker/migrations', file),
      'utf8',
    );
    sqlite.exec(sql);
  }

  let writes = 0;
  let reads = 0;

  const wrapStmt = (sql: string, bound: unknown[] = []): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      return wrapStmt(sql, values);
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      reads += 1;
      const row = sqlite.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      if (!row) return null;
      if (colName) return (row[colName] as T) ?? null;
      return row as T;
    },
    async all<T = Record<string, unknown>>() {
      reads += 1;
      const rows = sqlite.prepare(sql).all(...(bound as never[])) as T[];
      return { results: rows, success: true };
    },
    async run() {
      writes += 1;
      sqlite.prepare(sql).run(...(bound as never[]));
      return { success: true };
    },
  });

  const db: D1DatabaseLike = {
    prepare(sql: string) {
      return wrapStmt(sql);
    },
    async batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<T[]> {
      const out: T[] = [];
      for (const s of statements) {
        out.push((await s.run()) as T);
      }
      return out;
    },
  };

  return { db, writeCount: () => writes, readCount: () => reads };
}

describe('Cloudflare 48h Rolling Hot OHLC Buffer -> Desktop Permanent Archive + Auto-Purge', () => {
  it('retires shared 48h central D1 OHLC hot-buffer routes (401/410 BYO_BROKER_REQUIRED) while preserving D1 pruning primitives', async () => {
    const { db } = createInMemoryD1WithMigrations();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'test-super-secret-key-for-cloudflare-worker-256bit',
      ALLOWED_ORIGINS: '*',
    };

    let upstreamCalls = 0;
    const mockUpstream = async (): Promise<Response> => {
      upstreamCalls += 1;
      return new Response('[]', { status: 200 });
    };

    const workerFetch = async (input: string, init?: RequestInit): Promise<Response> => {
      const req = new Request(input, { method: init?.method, headers: init?.headers, body: init?.body });
      return handleWorkerRequest(req, env, mockUpstream);
    };

    // 1. Unauthenticated /api/market/candles fails closed with 401 (0 upstream calls)
    const r1 = await workerFetch(
      'https://sync.test/api/market/candles?provider=BINANCE_SPOT&symbol=BTCUSDT&timeframe=15m&window=48h&limit=200',
    );
    expect(r1.status).toBe(401);
    expect(upstreamCalls).toBe(0);

    // 2. Shared /api/market/buffer-stats & /api/market/buffer/prune return 410 Gone
    const statsRes = await workerFetch('https://sync.test/api/market/buffer-stats');
    expect(statsRes.status).toBe(410);
    const pruneRes = await workerFetch('https://sync.test/api/market/buffer/prune', { method: 'POST' });
    expect(pruneRes.status).toBe(410);

    // 3. Local D1 prune utility remains functional for clearing any historical rows
    const nowMs = Date.now();
    await getOrRefreshHotOhlcBuffer(
      db,
      { provider: 'BINANCE_SPOT', symbol: 'BTCUSDT', timeframe: '15m', limit: 50, nowMs },
      async () =>
        new Response(
          JSON.stringify([[nowMs - 2 * 3_600_000, '48000', '48400', '47900', '48300', '64', nowMs - 3_600_000]]),
          { status: 200 },
        ),
    );
    const fullPrune = await pruneExpiredOhlcBuffer(db, nowMs + 49 * 3_600_000, OHLC_HOT_RETENTION_MS);
    expect(fullPrune.deletedExpiredRows).toBe(1);
    const afterStats = await getHotOhlcBufferStats(db);
    expect(afterStats.activeRows).toBe(0);
    expect(typeof archiveCloudHotBufferToLocalDb).toBe('function');
  });

  it('enforces hard LRU max-rows cap so D1 can never exceed Free Tier storage', async () => {
    const { db } = createInMemoryD1WithMigrations();
    const nowMs = Date.now();
    const mockFetch = async () =>
      new Response(
        JSON.stringify([[nowMs - 3_600_000, '100', '105', '98', '103', '10', nowMs]]),
        { status: 200 },
      );

    for (const sym of ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT']) {
      await getOrRefreshHotOhlcBuffer(
        db,
        { provider: 'BINANCE_SPOT', symbol: sym, timeframe: '15m', limit: 50, nowMs: nowMs + sym.charCodeAt(0) },
        mockFetch,
      );
    }

    const report = await pruneExpiredOhlcBuffer(db, nowMs + 1000, OHLC_HOT_RETENTION_MS, 2);
    expect(report.evictedOverflowRows).toBe(2);
    expect(report.remainingRows).toBe(2);
  });
});
