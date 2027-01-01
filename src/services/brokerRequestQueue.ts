/**
 * Per-Broker Token-Bucket Request Queue, In-Flight Coalescing, AbortController & 429 Backoff.
 *
 * Prevents broker HTTP 429 rate-limit bursts during rapid symbol/timeframe switching across
 * Desktop, Web & Android Mobile:
 *  - Isolated token bucket per broker family (EXNESS, BINANCE, COINDCX, DELTA, CTRADER, INDIAN, MT5)
 *  - Priority scheduling (`high` active chart switches preempt `low` background prewarm)
 *  - Exact in-flight request coalescing (`dedupeKey`) with reference-counted AbortController:
 *      - Aborting one caller rejects only that caller without cancelling shared peers
 *      - Aborting the LAST caller cancels the underlying upstream fetch immediately
 *  - Optional `laneKey` cancellation so rapid symbol/TF switches drop stale queued requests in 0ms
 *  - Exponential backoff + jitter on HTTP 429 with observable `THROTTLED` UI state
 */

export type BrokerQueueKey =
  | 'EXNESS'
  | 'BINANCE'
  | 'COINDCX'
  | 'DELTA'
  | 'CTRADER'
  | 'INDIAN'
  | 'MT5'
  | 'DEFAULT';

export type BrokerRequestPriority = 'high' | 'normal' | 'low';

export interface BrokerBucketPolicy {
  capacity: number;
  refillPerSec: number;
  maxConcurrent: number;
}

export interface BrokerThrottleState {
  broker: BrokerQueueKey;
  throttled: boolean;
  untilMs: number;
  remainingMs: number;
  consecutive429: number;
  reason: string | null;
}

export interface EnqueueBrokerRequestOptions<T> {
  broker: BrokerQueueKey;
  dedupeKey?: string;
  /** Optional lane key (e.g. `chart-primary:tab1`); when `supersedeLane: true`, cancels older queued items in this lane. */
  laneKey?: string;
  supersedeLane?: boolean;
  priority?: BrokerRequestPriority;
  signal?: AbortSignal;
  /** Optional detector to automatically apply 429 backoff from resolved payload (when fetch wrapper does not throw). */
  inspectResult?: (result: T) => { isRateLimited?: boolean; retryAfterSec?: number; reason?: string } | void;
  execute: (signal: AbortSignal) => Promise<T>;
}

const DEFAULT_POLICIES: Record<BrokerQueueKey, BrokerBucketPolicy> = {
  EXNESS: { capacity: 6, refillPerSec: 4, maxConcurrent: 3 },
  BINANCE: { capacity: 10, refillPerSec: 8, maxConcurrent: 5 },
  COINDCX: { capacity: 6, refillPerSec: 4, maxConcurrent: 3 },
  DELTA: { capacity: 6, refillPerSec: 4, maxConcurrent: 3 },
  CTRADER: { capacity: 5, refillPerSec: 3.5, maxConcurrent: 3 },
  INDIAN: { capacity: 5, refillPerSec: 3, maxConcurrent: 2 },
  MT5: { capacity: 6, refillPerSec: 4, maxConcurrent: 3 },
  DEFAULT: { capacity: 8, refillPerSec: 5, maxConcurrent: 4 },
};

const MAX_BACKOFF_MS = 4_500;
const BASE_BACKOFF_MS = 1_200;
const HIGH_PRIORITY_MAX_COOLDOWN_WAIT_MS = 1_600;

function makeAbortError(message = 'The operation was aborted'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function priorityRank(p: BrokerRequestPriority): number {
  if (p === 'high') return 0;
  if (p === 'normal') return 1;
  return 2;
}

export function resolveBrokerQueueKey(
  instrumentIdOrProvider?: string | null,
  fallback: BrokerQueueKey = 'DEFAULT',
): BrokerQueueKey {
  const upper = String(instrumentIdOrProvider || '').trim().toUpperCase();
  if (!upper) return fallback;
  if (upper.startsWith('EXNESS') || upper.includes(':EXNESS')) return 'EXNESS';
  if (upper.startsWith('BINANCE') || upper.includes(':BINANCE')) return 'BINANCE';
  if (upper.startsWith('COINDCX') || upper.includes(':COINDCX')) return 'COINDCX';
  if (upper.startsWith('DELTA') || upper.includes(':DELTA')) return 'DELTA';
  if (upper.startsWith('CTRADER') || upper.includes(':CTRADER')) return 'CTRADER';
  if (upper.startsWith('MT5') || upper.includes(':MT5')) return 'MT5';
  if (
    upper.startsWith('FYERS') ||
    upper.startsWith('NSE') ||
    upper.startsWith('BSE') ||
    upper.startsWith('MCX') ||
    upper.startsWith('DHAN') ||
    upper.startsWith('ZERODHA') ||
    upper.startsWith('UPSTOX') ||
    upper.startsWith('ANGEL') ||
    upper.startsWith('INDIAN')
  ) {
    return 'INDIAN';
  }
  return fallback;
}

interface SharedFlight<T> {
  dedupeKey: string;
  broker: BrokerQueueKey;
  laneKey?: string;
  priority: BrokerRequestPriority;
  controller: AbortController;
  started: boolean;
  settled: boolean;
  cancelled: boolean;
  subscribers: Set<{
    resolve: (val: T) => void;
    reject: (err: unknown) => void;
    laneKey?: string;
    cleanupSignal?: () => void;
  }>;
  execute: (signal: AbortSignal) => Promise<T>;
  inspectResult?: EnqueueBrokerRequestOptions<T>['inspectResult'];
}

interface BrokerBucketState {
  policy: BrokerBucketPolicy;
  tokens: number;
  lastRefillMs: number;
  activeCount: number;
  queue: SharedFlight<unknown>[];
  pumpTimer: ReturnType<typeof setTimeout> | null;
  cooldownUntilMs: number;
  backgroundCooldownUntilMs: number;
  consecutive429: number;
  throttleReason: string | null;
  throttleClearTimer: ReturnType<typeof setTimeout> | null;
}

export type BrokerThrottleListener = (state: BrokerThrottleState) => void;

export class BrokerRequestQueueManager {
  private readonly buckets = new Map<BrokerQueueKey, BrokerBucketState>();
  private readonly inFlightByKey = new Map<string, SharedFlight<unknown>>();
  private readonly throttleListeners = new Set<BrokerThrottleListener>();
  private readonly customPolicies: Partial<Record<BrokerQueueKey, BrokerBucketPolicy>>;

  constructor(customPolicies: Partial<Record<BrokerQueueKey, BrokerBucketPolicy>> = {}) {
    this.customPolicies = customPolicies;
  }

  private getBucket(broker: BrokerQueueKey): BrokerBucketState {
    let bucket = this.buckets.get(broker);
    if (!bucket) {
      const policy = this.customPolicies[broker] ?? DEFAULT_POLICIES[broker] ?? DEFAULT_POLICIES.DEFAULT;
      bucket = {
        policy,
        tokens: policy.capacity,
        lastRefillMs: Date.now(),
        activeCount: 0,
        queue: [],
        pumpTimer: null,
        cooldownUntilMs: 0,
        backgroundCooldownUntilMs: 0,
        consecutive429: 0,
        throttleReason: null,
        throttleClearTimer: null,
      };
      this.buckets.set(broker, bucket);
    }
    return bucket;
  }

  private refillTokens(bucket: BrokerBucketState, nowMs: number): void {
    const elapsedSec = Math.max(0, (nowMs - bucket.lastRefillMs) / 1000);
    if (elapsedSec > 0) {
      bucket.tokens = Math.min(
        bucket.policy.capacity,
        bucket.tokens + elapsedSec * bucket.policy.refillPerSec,
      );
      bucket.lastRefillMs = nowMs;
    }
  }

  private emitThrottle(broker: BrokerQueueKey, bucket: BrokerBucketState): void {
    if (this.throttleListeners.size === 0) return;
    const nowMs = Date.now();
    const remainingMs = Math.max(0, bucket.cooldownUntilMs - nowMs);
    const snapshot: BrokerThrottleState = {
      broker,
      throttled: remainingMs > 0,
      untilMs: bucket.cooldownUntilMs,
      remainingMs,
      consecutive429: bucket.consecutive429,
      reason: remainingMs > 0 ? bucket.throttleReason : null,
    };
    for (const listener of this.throttleListeners) {
      try {
        listener(snapshot);
      } catch {
        // Isolate subscriber exceptions
      }
    }
  }

  public onThrottleChange(listener: BrokerThrottleListener): () => void {
    this.throttleListeners.add(listener);
    return () => {
      this.throttleListeners.delete(listener);
    };
  }

  public getThrottleState(broker: BrokerQueueKey): BrokerThrottleState {
    const bucket = this.getBucket(broker);
    const remainingMs = Math.max(0, bucket.cooldownUntilMs - Date.now());
    return {
      broker,
      throttled: remainingMs > 0,
      untilMs: bucket.cooldownUntilMs,
      remainingMs,
      consecutive429: bucket.consecutive429,
      reason: remainingMs > 0 ? bucket.throttleReason : null,
    };
  }

  private scheduleThrottleClear(broker: BrokerQueueKey, bucket: BrokerBucketState): void {
    if (bucket.throttleClearTimer) {
      clearTimeout(bucket.throttleClearTimer);
      bucket.throttleClearTimer = null;
    }
    const targetUntil = Math.max(bucket.cooldownUntilMs, bucket.backgroundCooldownUntilMs);
    if (targetUntil <= 0) return;
    const clearDelay = Math.max(50, targetUntil - Date.now() + 25);
    bucket.throttleClearTimer = setTimeout(() => {
      bucket.throttleClearTimer = null;
      const now = Date.now();
      if (now >= bucket.cooldownUntilMs) {
        bucket.cooldownUntilMs = 0;
      }
      if (now >= bucket.backgroundCooldownUntilMs) {
        bucket.backgroundCooldownUntilMs = 0;
      }
      if (bucket.cooldownUntilMs === 0 && bucket.backgroundCooldownUntilMs === 0) {
        bucket.throttleReason = null;
        // Grant a single smooth probe token post-cooldown instead of bursting full capacity
        bucket.tokens = Math.max(bucket.tokens, 1);
        bucket.lastRefillMs = now;
        this.emitThrottle(broker, bucket);
        this.pumpBucket(broker);
      } else {
        this.scheduleThrottleClear(broker, bucket);
        this.pumpBucket(broker);
      }
    }, clearDelay);
  }

  public markThrottled(
    broker: BrokerQueueKey,
    retryAfterSec?: number | null,
    reason?: string | null,
  ): number {
    const bucket = this.getBucket(broker);
    bucket.consecutive429 += 1;
    const expDelay = Math.min(
      MAX_BACKOFF_MS,
      BASE_BACKOFF_MS * Math.pow(2, Math.min(bucket.consecutive429 - 1, 5)),
    );
    const jitter = Math.round(expDelay * (0.1 + Math.random() * 0.25));
    const retryAfterMs =
      typeof retryAfterSec === 'number' && Number.isFinite(retryAfterSec) && retryAfterSec > 0
        ? Math.min(MAX_BACKOFF_MS, Math.round(retryAfterSec * 1_000))
        : 0;
    const cooldownMs = Math.min(MAX_BACKOFF_MS, Math.max(retryAfterMs, expDelay + jitter));
    const untilMs = Date.now() + cooldownMs;
    if (untilMs > bucket.cooldownUntilMs) {
      bucket.cooldownUntilMs = untilMs;
    }
    if (untilMs > bucket.backgroundCooldownUntilMs) {
      bucket.backgroundCooldownUntilMs = untilMs;
    }
    bucket.throttleReason =
      reason || `${broker} rate limit active (${Math.ceil(cooldownMs / 1000)}s backoff)`;
    // Hold tokens at 0 until cooldown ends so bucket does not accumulate a post-429 burst
    bucket.tokens = 0;
    bucket.lastRefillMs = Math.max(Date.now(), bucket.cooldownUntilMs);

    this.scheduleThrottleClear(broker, bucket);
    this.emitThrottle(broker, bucket);
    return cooldownMs;
  }

  public markSuccess(broker: BrokerQueueKey): void {
    const bucket = this.getBucket(broker);
    const wasThrottled =
      bucket.cooldownUntilMs > 0 || bucket.backgroundCooldownUntilMs > 0 || bucket.consecutive429 > 0;
    bucket.consecutive429 = 0;
    const now = Date.now();
    if (
      (bucket.cooldownUntilMs > 0 && now >= bucket.cooldownUntilMs) ||
      (bucket.backgroundCooldownUntilMs > 0 && now >= bucket.backgroundCooldownUntilMs)
    ) {
      bucket.cooldownUntilMs = 0;
      bucket.backgroundCooldownUntilMs = 0;
      bucket.throttleReason = null;
      if (bucket.throttleClearTimer) {
        clearTimeout(bucket.throttleClearTimer);
        bucket.throttleClearTimer = null;
      }
      if (wasThrottled) {
        this.emitThrottle(broker, bucket);
      }
    }
  }

  /**
   * Detaches matching-lane subscribers from a flight; aborts the underlying flight only
   * when zero subscribers remain (safe for cross-lane coalescing).
   */
  private detachLaneSubscribers(flight: SharedFlight<unknown>, targetLane: string, err: Error): boolean {
    let matched = false;
    for (const sub of Array.from(flight.subscribers)) {
      if (sub.laneKey === targetLane) {
        matched = true;
        sub.cleanupSignal?.();
        flight.subscribers.delete(sub);
        sub.reject(err);
      }
    }
    if (matched && flight.subscribers.size === 0 && !flight.settled) {
      this.cancelFlight(flight, err);
    }
    return matched;
  }

  /**
   * Cancels pending (not yet dispatched) — and optionally active — requests for a lane.
   * Uses a snapshot before calling `cancelFlight` so in-place queue mutations never skip siblings!
   */
  public cancelLane(
    laneKey: string,
    options?: { includeActive?: boolean; excludeDedupeKey?: string },
  ): number {
    const targetLane = laneKey.trim();
    if (!targetLane) return 0;
    let cancelled = 0;
    const err = makeAbortError('Superseded by newer chart switch');

    for (const bucket of this.buckets.values()) {
      const snapshot = [...bucket.queue];
      for (const flight of snapshot) {
        if (options?.excludeDedupeKey && flight.dedupeKey === options.excludeDedupeKey) {
          continue;
        }
        const hasLaneSub = Array.from(flight.subscribers).some((s) => s.laneKey === targetLane);
        if (hasLaneSub || (flight.laneKey === targetLane && flight.subscribers.size === 0)) {
          if (this.detachLaneSubscribers(flight, targetLane, err)) {
            cancelled += 1;
          } else if (flight.subscribers.size === 0) {
            this.cancelFlight(flight, err);
            cancelled += 1;
          }
        }
      }
    }

    if (options?.includeActive) {
      for (const flight of Array.from(this.inFlightByKey.values())) {
        if (
          flight.started &&
          !flight.settled &&
          (!options?.excludeDedupeKey || flight.dedupeKey !== options.excludeDedupeKey)
        ) {
          if (this.detachLaneSubscribers(flight, targetLane, err)) {
            cancelled += 1;
          }
        }
      }
    }

    return cancelled;
  }

  public enqueue<T>(options: EnqueueBrokerRequestOptions<T>): Promise<T> {
    const {
      broker,
      priority = 'normal',
      signal,
      laneKey,
      supersedeLane = false,
      execute,
      inspectResult,
    } = options;

    if (signal?.aborted) {
      return Promise.reject(makeAbortError());
    }

    const dedupeKey =
      options.dedupeKey?.trim() ||
      `__anon::${broker}::${Date.now()}::${Math.random().toString(36).slice(2, 9)}`;

    if (supersedeLane && laneKey) {
      this.cancelLane(laneKey, { includeActive: false, excludeDedupeKey: dedupeKey });
    }

    // In-flight coalescing: share the active/queued flight when dedupeKey matches
    const existing = options.dedupeKey
      ? (this.inFlightByKey.get(dedupeKey) as SharedFlight<T> | undefined)
      : undefined;
    if (existing && !existing.settled && !existing.cancelled) {
      const promise = this.attachSubscriber(existing, signal, laneKey);
      if (priorityRank(priority) < priorityRank(existing.priority)) {
        existing.priority = priority;
        const bucket = this.getBucket(broker);
        const qIdx = bucket.queue.indexOf(existing as SharedFlight<unknown>);
        if (qIdx > 0) {
          bucket.queue.splice(qIdx, 1);
          this.insertByPriority(bucket.queue, existing as SharedFlight<unknown>);
        }
        this.pumpBucket(broker);
      }
      return promise;
    }

    const flight: SharedFlight<T> = {
      dedupeKey,
      broker,
      laneKey,
      priority,
      controller: new AbortController(),
      started: false,
      settled: false,
      cancelled: false,
      subscribers: new Set(),
      execute,
      inspectResult,
    };

    const promise = this.attachSubscriber(flight, signal, laneKey);
    this.inFlightByKey.set(dedupeKey, flight as SharedFlight<unknown>);

    const bucket = this.getBucket(broker);
    this.insertByPriority(bucket.queue, flight as SharedFlight<unknown>);
    this.pumpBucket(broker);

    return promise;
  }

  private attachSubscriber<T>(
    flight: SharedFlight<T>,
    signal?: AbortSignal,
    laneKey?: string,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const sub: {
        resolve: (val: T) => void;
        reject: (err: unknown) => void;
        laneKey?: string;
        cleanupSignal?: () => void;
      } = { resolve, reject, laneKey };

      if (signal) {
        const onAbort = () => {
          sub.cleanupSignal?.();
          flight.subscribers.delete(sub);
          reject(makeAbortError());
          // If the LAST caller subscribed to this coalesced flight aborted, cancel upstream immediately!
          if (flight.subscribers.size === 0 && !flight.settled) {
            this.cancelFlight(flight as SharedFlight<unknown>, makeAbortError());
          }
        };
        if (signal.aborted) {
          reject(makeAbortError());
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
        sub.cleanupSignal = () => signal.removeEventListener('abort', onAbort);
      }

      flight.subscribers.add(sub);
    });
  }

  private insertByPriority(
    queue: SharedFlight<unknown>[],
    flight: SharedFlight<unknown>,
  ): void {
    const rank = priorityRank(flight.priority);
    let idx = queue.length;
    for (let i = 0; i < queue.length; i += 1) {
      if (priorityRank(queue[i].priority) > rank) {
        idx = i;
        break;
      }
    }
    queue.splice(idx, 0, flight);
  }

  private cancelFlight(flight: SharedFlight<unknown>, err: Error): void {
    if (flight.settled || flight.cancelled) return;
    flight.cancelled = true;
    flight.settled = true;
    if (this.inFlightByKey.get(flight.dedupeKey) === flight) {
      this.inFlightByKey.delete(flight.dedupeKey);
    }
    const bucket = this.buckets.get(flight.broker);
    if (bucket) {
      const qIdx = bucket.queue.indexOf(flight);
      if (qIdx >= 0) {
        bucket.queue.splice(qIdx, 1);
      }
    }
    try {
      flight.controller.abort();
    } catch {
      // ignore
    }
    for (const sub of Array.from(flight.subscribers)) {
      sub.cleanupSignal?.();
      sub.reject(err);
    }
    flight.subscribers.clear();
  }

  private pumpBucket(broker: BrokerQueueKey): void {
    const bucket = this.getBucket(broker);
    if (bucket.pumpTimer) {
      clearTimeout(bucket.pumpTimer);
      bucket.pumpTimer = null;
    }

    while (bucket.queue.length > 0) {
      const nowMs = Date.now();
      this.refillTokens(bucket, nowMs);
      const head = bucket.queue[0];

      // Interactive `high`-priority switches probe after <= 1.6s while `normal`/`low` background work
      // strictly honors the full `backgroundCooldownUntilMs` backoff window!
      if (head && head.priority === 'high') {
        if (bucket.cooldownUntilMs > nowMs) {
          const remainingCooldownMs = bucket.cooldownUntilMs - nowMs;
          if (remainingCooldownMs > HIGH_PRIORITY_MAX_COOLDOWN_WAIT_MS) {
            bucket.cooldownUntilMs = nowMs + HIGH_PRIORITY_MAX_COOLDOWN_WAIT_MS;
            bucket.lastRefillMs = Math.max(nowMs, bucket.cooldownUntilMs);
            this.scheduleThrottleClear(broker, bucket);
          }
          const waitMs = Math.max(25, bucket.cooldownUntilMs - nowMs);
          bucket.pumpTimer = setTimeout(() => {
            bucket.pumpTimer = null;
            this.pumpBucket(broker);
          }, waitMs);
          return;
        }
        // Grant a single probe token when high-priority exits cooldown cleanly
        if (bucket.tokens < 1 && bucket.backgroundCooldownUntilMs > nowMs) {
          bucket.tokens = 1;
        }
      } else {
        const effectiveBgCooldown = Math.max(bucket.cooldownUntilMs, bucket.backgroundCooldownUntilMs);
        if (effectiveBgCooldown > nowMs) {
          const waitMs = Math.max(25, effectiveBgCooldown - nowMs);
          bucket.pumpTimer = setTimeout(() => {
            bucket.pumpTimer = null;
            this.pumpBucket(broker);
          }, waitMs);
          return;
        }
      }

      if (bucket.activeCount >= bucket.policy.maxConcurrent) {
        return;
      }

      if (bucket.tokens < 1) {
        const waitMs = Math.max(
          20,
          Math.ceil(((1 - bucket.tokens) / Math.max(0.1, bucket.policy.refillPerSec)) * 1000),
        );
        bucket.pumpTimer = setTimeout(() => {
          bucket.pumpTimer = null;
          this.pumpBucket(broker);
        }, waitMs);
        return;
      }

      const next = bucket.queue.shift();
      if (!next || next.cancelled || next.settled || next.subscribers.size === 0) {
        continue;
      }

      bucket.tokens -= 1;
      bucket.activeCount += 1;
      next.started = true;
      void this.dispatchFlight(broker, bucket, next);
    }
  }

  private async dispatchFlight(
    broker: BrokerQueueKey,
    bucket: BrokerBucketState,
    flight: SharedFlight<unknown>,
  ): Promise<void> {
    try {
      const result = await flight.execute(flight.controller.signal);
      if (flight.cancelled || flight.settled) return;

      const inspection = flight.inspectResult?.(result);
      if (inspection?.isRateLimited) {
        this.markThrottled(broker, inspection.retryAfterSec, inspection.reason);
      } else {
        this.markSuccess(broker);
      }

      flight.settled = true;
      if (this.inFlightByKey.get(flight.dedupeKey) === flight) {
        this.inFlightByKey.delete(flight.dedupeKey);
      }
      for (const sub of Array.from(flight.subscribers)) {
        sub.cleanupSignal?.();
        sub.resolve(result);
      }
      flight.subscribers.clear();
    } catch (err) {
      if (flight.cancelled || flight.settled) return;

      const msg = err instanceof Error ? err.message : String(err);
      const isAbort = err instanceof Error && err.name === 'AbortError';
      if (!isAbort && /\b429\b|too many requests|rate[- ]?limit/i.test(msg)) {
        const secMatch = /(\d+)\s*s(?:\s+remaining|\b)/i.exec(msg);
        const sec = secMatch ? Number(secMatch[1]) : undefined;
        this.markThrottled(broker, sec, msg);
      }

      flight.settled = true;
      if (this.inFlightByKey.get(flight.dedupeKey) === flight) {
        this.inFlightByKey.delete(flight.dedupeKey);
      }
      for (const sub of Array.from(flight.subscribers)) {
        sub.cleanupSignal?.();
        sub.reject(err);
      }
      flight.subscribers.clear();
    } finally {
      bucket.activeCount = Math.max(0, bucket.activeCount - 1);
      this.pumpBucket(broker);
    }
  }

  public clearAll(reason = 'Session cleared'): void {
    const abortErr = makeAbortError(reason);
    for (const flight of Array.from(this.inFlightByKey.values())) {
      this.cancelFlight(flight, abortErr);
    }
    this.inFlightByKey.clear();
    for (const [broker, bucket] of this.buckets.entries()) {
      for (const queued of [...bucket.queue]) {
        this.cancelFlight(queued, abortErr);
      }
      bucket.queue = [];
      if (bucket.pumpTimer) {
        clearTimeout(bucket.pumpTimer);
        bucket.pumpTimer = null;
      }
      if (bucket.throttleClearTimer) {
        clearTimeout(bucket.throttleClearTimer);
        bucket.throttleClearTimer = null;
      }
      const wasThrottled = bucket.cooldownUntilMs > 0 || bucket.backgroundCooldownUntilMs > 0;
      bucket.cooldownUntilMs = 0;
      bucket.backgroundCooldownUntilMs = 0;
      bucket.consecutive429 = 0;
      bucket.throttleReason = null;
      bucket.tokens = bucket.policy.capacity;
      bucket.lastRefillMs = Date.now();
      if (wasThrottled) {
        this.emitThrottle(broker, bucket);
      }
    }
  }

  public getDiagnostics(): Record<
    string,
    { queued: number; active: number; tokens: number; throttled: boolean; remainingMs: number }
  > {
    const out: Record<
      string,
      { queued: number; active: number; tokens: number; throttled: boolean; remainingMs: number }
    > = {};
    const nowMs = Date.now();
    for (const [broker, bucket] of this.buckets.entries()) {
      this.refillTokens(bucket, nowMs);
      const remainingMs = Math.max(0, bucket.cooldownUntilMs - nowMs);
      out[broker] = {
        queued: bucket.queue.length,
        active: bucket.activeCount,
        tokens: Number(bucket.tokens.toFixed(2)),
        throttled: remainingMs > 0,
        remainingMs,
      };
    }
    return out;
  }
}

export const sharedBrokerRequestQueue = new BrokerRequestQueueManager();
