import { useEffect, useRef, useState } from 'react';
import { sharedCloudSyncClient } from '../../services/cloudSyncClient';
import {
  BYO_BROKER_REQUIRED_MESSAGE,
  isFamilyAuthorizedForData,
  isInstrumentAuthorizedForData,
  subscribeByoAuthPolicy,
} from '../../services/byoFeedPolicy';
import { sharedCloudBrokerSyncManager } from '../../services/trading/cloudBrokerSyncManager';
import {
  isSimulationModeActive,
  sharedSimulationFeedEngine,
  subscribeSimulationMode,
} from '../../services/simulationFeedEngine';
import { mergeCandlePreservingRange } from '../../utils/candle-merge';
import {
  alignMobileCandleBucketOpenMs,
  getMobileCandleCloseTimeMs,
  isMobileLiveTickPlausible,
  isMobileMarketOpen,
  sanitizeAndAlignMobileCandles,
  timeframeToMobileMs,
} from '../mobileTimeframeAlign';
import type { CanonicalCandle } from '../../types/market';
import { fetchMobileOhlcCandles, subscribeMobileLiveCandle } from '../mobileMarketFeed';
import { markMobileChartFirstRender } from '../mobileTelemetry';
import { loadCachedWebCandles, mergeAndDedupeCandles, saveCachedWebCandles } from '../webHistoryCache';
import { INITIAL_CANDLE_LIMIT } from './mobileAppConstants';
import { sharedLicenseManager } from '../../services/licenseManager';
import type { UseMobileChartDataStreamParams } from './mobileAppViewTypes';

export function useMobileChartDataStream(params: UseMobileChartDataStreamParams): void {
  const {
    timeframe,
    mobileFullscreenRef,
    isDesktopWebRef,
    watchlistQuotes,
    setLiveActiveQuote,
    mobilePrimaryTabRef,
    setCandles,
    setLoadingCandles,
    setBackfillingHistory,
    setHasMoreHistory,
    setFeedError,
    setFeedSource,
    setIsOnline,
    isOnlineRef,
    onlineReconnectTick,
    streamFailStreakRef,
    setLegend,
    setAlertTargetPrice,
    cloudState,
    vaultReady,
    controllerRef,
    livePriceSpanRef,
    liveTickDotRef,
    candlesRef,
    canvasNeedsSyncRef,
    backfillAbortRef,
    evaluateActiveAlertsRef,
    indicatorsRef,
    chartTypeRef,
    prevCloseRef,
    backfillInFlightRef,
    hasMoreHistoryRef,
    activeSeriesKeyRef,
    isChartHydratedRef,
    isAuthenticated,
    effectiveWorkerUrl,
    activeSymbol,
    isMarketOpenRef,
    isLight,
    activeOptionFyersContract,
  } = params;

  const isLightRef = useRef(isLight);
  isLightRef.current = isLight;
  const [simModeActive, setSimModeActive] = useState<boolean>(() => isSimulationModeActive());
  const [byoAuthTick, setByoAuthTick] = useState(0);

  useEffect(() => {
    setSimModeActive(isSimulationModeActive());
    const computeMobileByoAuthSig = () => {
      const cloud = sharedCloudBrokerSyncManager.getSnapshot();
      return JSON.stringify({
        indian: isFamilyAuthorizedForData('INDIAN'),
        forex: isFamilyAuthorizedForData('FOREX'),
        coindcx: isFamilyAuthorizedForData('COINDCX'),
        delta: isFamilyAuthorizedForData('DELTA'),
        binance: isFamilyAuthorizedForData('BINANCE'),
        primaryIndian: cloud?.activeDataBrokers?.indian ?? null,
        activeForex: cloud?.activeDataBrokers?.forex ?? null,
        exnessAccount: cloud?.exnessApi?.connected ? cloud.exnessApi.accountId : null,
        mt5Online: Boolean(cloud?.mt5?.connected && cloud?.mt5?.eaOnline),
      });
    };
    let prevAuthSig = computeMobileByoAuthSig();
    const unsubSim = subscribeSimulationMode((next) => setSimModeActive(next));
    const unsubAuth = subscribeByoAuthPolicy(() => {
      const nextSig = computeMobileByoAuthSig();
      if (nextSig === prevAuthSig) return;
      prevAuthSig = nextSig;
      setByoAuthTick((v) => v + 1);
    });
    return () => {
      unsubSim();
      unsubAuth();
    };
  }, []);

  useEffect(() => {
    if (!isAuthenticated || !vaultReady) return;
    if (!simModeActive && !isInstrumentAuthorizedForData(activeSymbol.id, activeSymbol.symbol, activeSymbol.provider)) {
      candlesRef.current = [];
      setCandles([]);
      controllerRef.current?.setCandles([]);
      controllerRef.current?.setIndicators([], activeSymbol.provider);
      setLiveActiveQuote(null);
      setLegend(null);
      setHasMoreHistory(false);
      setBackfillingHistory(false);
      setLoadingCandles(false);
      setFeedError(BYO_BROKER_REQUIRED_MESSAGE);
      return;
    }
    let cancelled = false;
    let hydrateUnlockTimer: number | null = null;
    const seriesKey = `${activeSymbol.id}::${timeframe}`;
    activeSeriesKeyRef.current = seriesKey;
    streamFailStreakRef.current = 0;
    isChartHydratedRef.current = false;
    hasMoreHistoryRef.current = true;
    backfillAbortRef.current?.abort();
    backfillAbortRef.current = null;
    backfillInFlightRef.current = false;
    canvasNeedsSyncRef.current = false;
    // Synchronously purge previous symbol/timeframe candles so live ticks can never contaminate a new series
    const abortController = new AbortController();
    candlesRef.current = [];
    setCandles([]);
    setLiveActiveQuote(null);
    setLegend(null);
    setHasMoreHistory(true);
    setBackfillingHistory(false);
    setLoadingCandles(true);
    setFeedError(null);
    prevCloseRef.current = null;

    const latestViewportRange = (len: number) => {
      const visibleCount = Math.min(Math.max(len, 24), 58);
      const rightPad = Math.max(4, Math.min(8, Math.round(visibleCount * 0.1)));
      return {
        from: Math.max(0, len - visibleCount),
        to: len - 1 + rightPad,
      };
    };

    // 60-FPS smooth live candle animator + decoupled React state throttle:
    //  - Canvas & header live price update at full 60 FPS with zero React re-render jank
    //  - React `candles` / `watchlistQuotes` state syncs at 4Hz (or immediately on bar rollover)
    let animRafId: number | null = null;
    let reactSyncTimer: number | null = null;
    let pendingReactBar: CanonicalCandle | null = null;
    let pendingQuoteTick: { price: number; bid: number | null; ask: number | null } | null = null;
    let targetBar: CanonicalCandle | null = null;
    let paintedOpenTimeMs: number | null = null;
    let visualClose: number | null = null;
    let animFromClose: number | null = null;
    let animStartMs = 0;
    let animDurationMs = 70;
    let lastRealPrice: number | null = null;
    let lastTickArrivedMs = 0;

    const cancelPendingCandleAnim = () => {
      if (
        animRafId !== null &&
        typeof window !== 'undefined' &&
        typeof window.cancelAnimationFrame === 'function'
      ) {
        window.cancelAnimationFrame(animRafId);
      }
      animRafId = null;
      targetBar = null;
      animFromClose = null;
    };

    const updateHeaderPriceDom = (price: number, dir: 'up' | 'down' | 'flat') => {
      const span = livePriceSpanRef.current;
      const dot = liveTickDotRef.current;
      const showLiveColor = isOnlineRef.current && isMarketOpenRef.current;
      if (span) {
        span.textContent = price.toFixed(activeSymbol.pricePrecision);
        if (!showLiveColor) {
          span.style.color = isLightRef.current ? '#64748B' : '#94A3B8';
          span.style.textShadow = 'none';
        } else if (dir === 'up') {
          span.style.color = '#10B981';
          span.style.textShadow = '0 0 10px rgba(16,185,129,0.55)';
        } else if (dir === 'down') {
          span.style.color = '#F43F5E';
          span.style.textShadow = '0 0 10px rgba(244,63,94,0.55)';
        }
      }
      if (dot) {
        if (!showLiveColor) {
          dot.style.backgroundColor = '#64748B';
          dot.style.boxShadow = 'none';
        } else {
          dot.style.backgroundColor = dir === 'down' ? '#F43F5E' : '#10B981';
          dot.style.boxShadow =
            dir === 'down' ? '0 0 8px rgba(244,63,94,0.85)' : '0 0 8px rgba(16,185,129,0.85)';
        }
      }
    };

    const flushReactState = () => {
      reactSyncTimer = null;
      if (cancelled) return;
      const bar = pendingReactBar;
      const qTick = pendingQuoteTick;
      pendingReactBar = null;
      pendingQuoteTick = null;
      if (bar) {
        setCandles((prev) => {
          if (prev.length === 0) return [bar];
          const last = prev[prev.length - 1];
          if (bar.openTimeMs < last.openTimeMs) return prev;
          if (last.openTimeMs === bar.openTimeMs) {
            const mergedBar = mergeCandlePreservingRange(last, bar);
            if (mergedBar === last) return prev;
            return [...prev.slice(0, -1), mergedBar];
          }
          return [...prev, bar].slice(-sharedLicenseManager.getMaxHistoricBars());
        });
        // Run alert side effects strictly OUTSIDE React state updater (StrictMode-pure)
        evaluateActiveAlertsRef.current(bar, candlesRef.current);
      }
      const latestPx = qTick?.price ?? bar?.close ?? null;
      if (latestPx !== null && Number.isFinite(latestPx) && latestPx > 0) {
        setLiveActiveQuote((prev) => ({
          price: latestPx,
          bid: qTick?.bid ?? prev?.bid ?? null,
          ask: qTick?.ask ?? prev?.ask ?? null,
          changePct: prev?.changePct ?? null,
        }));
      }
    };

    const scheduleReactFlush = (immediate = false) => {
      if (immediate) {
        if (reactSyncTimer !== null) {
          window.clearTimeout(reactSyncTimer);
          reactSyncTimer = null;
        }
        flushReactState();
        return;
      }
      if (reactSyncTimer === null && typeof window !== 'undefined') {
        reactSyncTimer = window.setTimeout(flushReactState, 220);
      }
    };

    const isChartVisibleNow = () =>
      isDesktopWebRef.current || mobileFullscreenRef.current || mobilePrimaryTabRef.current === 'chart';

    const runCandleAnimFrame = (nowPerf: number) => {
      animRafId = null;
      if (cancelled || !targetBar) return;
      if (typeof document !== 'undefined' && (document.hidden || !isChartVisibleNow())) {
        canvasNeedsSyncRef.current = true;
        return;
      }
      const ctrl = controllerRef.current;
      if (!ctrl) return;

      const t =
        animDurationMs > 0 && animFromClose !== null
          ? Math.min(1, Math.max(0, (nowPerf - animStartMs) / animDurationMs))
          : 1;
      // Smooth cubic ease-out between two consecutive real exchange prices
      const eased = 1 - Math.pow(1 - t, 3);
      const rawInterp =
        animFromClose !== null
          ? animFromClose + (targetBar.close - animFromClose) * eased
          : targetBar.close;
      const clampedClose = Math.min(targetBar.high, Math.max(targetBar.low, rawInterp));
      visualClose = t >= 1 ? targetBar.close : clampedClose;
      paintedOpenTimeMs = targetBar.openTimeMs;

      ctrl.updateCandle(
        t >= 1
          ? targetBar
          : {
              ...targetBar,
              close: visualClose,
            },
        t < 1 ? { skipIndicatorSync: true } : undefined,
      );

      if (t < 1 && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        animRafId = window.requestAnimationFrame(runCandleAnimFrame);
      }
    };

    const scheduleCanvasCandlePaint = (liveBar: CanonicalCandle) => {
      targetBar = liveBar;
      if (typeof document !== 'undefined' && (document.hidden || !isChartVisibleNow())) {
        canvasNeedsSyncRef.current = true;
        return;
      }
      const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const sameBar = paintedOpenTimeMs === liveBar.openTimeMs && visualClose !== null;
      const tickGapMs = lastTickArrivedMs > 0 ? nowPerf - lastTickArrivedMs : 400;
      lastTickArrivedMs = nowPerf;

      const isHighFreqWs =
        liveBar.source === 'binance_ws' ||
        liveBar.source === 'bybit_ws' ||
        liveBar.source === 'coindcx_ws' ||
        liveBar.source === 'okx_ws';

      if (!sameBar || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
        animFromClose = null;
        animDurationMs = 0;
        visualClose = liveBar.close;
        paintedOpenTimeMs = liveBar.openTimeMs;
        controllerRef.current?.updateCandle(liveBar);
        return;
      }

      // Fast WS bursts (<120ms apart): crisp 45ms micro-glide; Forex/SSE ticks (~400ms): smooth 140ms glide
      animFromClose = visualClose;
      animStartMs = nowPerf;
      animDurationMs = isHighFreqWs ? (tickGapMs < 90 ? 40 : 65) : 145;
      if (animRafId === null) {
        animRafId = window.requestAnimationFrame(runCandleAnimFrame);
      }
    };

    let gapHealInFlight = false;
    let lastGapHealMs = 0;

    // Zero-network Synthetic Simulation Mode branch (never writes into real IndexedDB cache!)
    if (simModeActive) {
      const simOwnerId = `mobile-sim:${seriesKey}`;
      const simInitial = sharedSimulationFeedEngine.getHistoricalCandles({
        instrumentId: activeSymbol.id,
        symbol: activeSymbol.symbol,
        timeframe,
        limit: INITIAL_CANDLE_LIMIT,
      });
      const initialBars = simInitial.candles;
      candlesRef.current = [...initialBars];
      if (initialBars.length > 0) {
        const tail = initialBars[initialBars.length - 1];
        paintedOpenTimeMs = tail.openTimeMs;
        visualClose = tail.close;
        lastRealPrice = tail.close;
        prevCloseRef.current = tail.close;
        setAlertTargetPrice(tail.close.toFixed(activeSymbol.pricePrecision));
        setLiveActiveQuote({
          price: tail.close,
          bid: null,
          ask: null,
          changePct: 0,
        });
        updateHeaderPriceDom(tail.close, 'flat');
      }
      setCandles([...initialBars]);
      setHasMoreHistory(simInitial.hasMoreBefore);
      setFeedSource('Simulation · Synthetic');
      setFeedError(null);
      setLoadingCandles(false);
      controllerRef.current?.setCandles(initialBars, {
        pricePrecision: activeSymbol.pricePrecision,
        pipSize: activeSymbol.pipSize,
        chartType: chartTypeRef.current,
        initialLogicalRange: latestViewportRange(initialBars.length),
        forceInitialLogicalRange: true,
      });
      controllerRef.current?.resetPriceScale();
      controllerRef.current?.setIndicators(indicatorsRef.current, activeSymbol.provider);
      hydrateUnlockTimer = window.setTimeout(() => {
        if (!cancelled && activeSeriesKeyRef.current === seriesKey) {
          isChartHydratedRef.current = true;
        }
      }, 200);

      sharedSimulationFeedEngine.acquireStream({
        instrumentId: activeSymbol.id,
        symbol: activeSymbol.symbol,
        timeframe,
        ownerId: simOwnerId,
      });

      const unsubSimEvents = sharedSimulationFeedEngine.onStreamEvent((event) => {
        if (cancelled || !event?.payload) return;
        const p = event.payload;
        const pInst = String(p.instrumentId || '').trim().toUpperCase();
        if (pInst && pInst !== activeSymbol.id.trim().toUpperCase()) return;

        if (event.type === 'live_quote_update') {
          const px = Number(p.lastPrice ?? p.price);
          if (!Number.isFinite(px) || px <= 0) return;
          const dir: 'up' | 'down' | 'flat' =
            lastRealPrice === null ? 'flat' : px > lastRealPrice ? 'up' : px < lastRealPrice ? 'down' : 'flat';
          lastRealPrice = px;
          updateHeaderPriceDom(px, dir);
          pendingQuoteTick = {
            price: px,
            bid: typeof p.bidPrice === 'number' ? p.bidPrice : null,
            ask: typeof p.askPrice === 'number' ? p.askPrice : null,
          };
          scheduleReactFlush(false);
          return;
        }

        if (event.type === 'live_candle_update') {
          const liveBar = p.candle as CanonicalCandle | undefined;
          if (!liveBar || String(p.timeframe || '') !== String(timeframe)) return;
          const curr = candlesRef.current;
          let mergedLiveBar = liveBar;
          let isRollover = false;
          if (curr.length === 0) {
            candlesRef.current = [liveBar];
            isRollover = true;
          } else {
            const last = curr[curr.length - 1];
            if (liveBar.openTimeMs < last.openTimeMs) return;
            if (last.openTimeMs === liveBar.openTimeMs) {
              mergedLiveBar = mergeCandlePreservingRange(last, liveBar);
              curr[curr.length - 1] = mergedLiveBar;
            } else {
              candlesRef.current = [...curr, liveBar].slice(-sharedLicenseManager.getMaxHistoricBars());
              isRollover = true;
            }
          }
          scheduleCanvasCandlePaint(mergedLiveBar);
          pendingReactBar = mergedLiveBar;
          scheduleReactFlush(isRollover);
        }
      });

      return () => {
        cancelled = true;
        abortController.abort();
        backfillAbortRef.current?.abort();
        backfillAbortRef.current = null;
        if (hydrateUnlockTimer !== null) window.clearTimeout(hydrateUnlockTimer);
        if (animRafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(animRafId);
        }
        if (reactSyncTimer !== null && typeof window !== 'undefined') {
          window.clearTimeout(reactSyncTimer);
        }
        unsubSimEvents();
        sharedSimulationFeedEngine.releaseStream(activeSymbol.id, timeframe, simOwnerId);
      };
    }

    let stopLive = subscribeMobileLiveCandle(
      activeSymbol,
      timeframe,
      effectiveWorkerUrl,
      () => {
        const arr = candlesRef.current;
        if (arr.length === 0) return null;
        const last = arr[arr.length - 1];
        return last.instrumentId === activeSymbol.id && last.timeframe === timeframe ? last : null;
      },
      (liveBar) => {
        if (cancelled || liveBar.instrumentId !== activeSymbol.id || liveBar.timeframe !== timeframe) return;
        const curr = candlesRef.current;
        const currLast = curr.length > 0 ? curr[curr.length - 1] : null;
        if (currLast && !isMobileLiveTickPlausible(currLast.close, liveBar.close, activeSymbol)) {
          return;
        }
        if (currLast) {
          if (liveBar.openTimeMs < currLast.openTimeMs) {
            // Drop stale out-of-order live bar so it never corrupts canvas or candles state
            return;
          }
          if (currLast.openTimeMs === liveBar.openTimeMs && currLast.isComplete && !liveBar.isComplete) {
            return;
          }
        }
        const dir: 'up' | 'down' | 'flat' =
          lastRealPrice === null
            ? 'flat'
            : liveBar.close > lastRealPrice
              ? 'up'
              : liveBar.close < lastRealPrice
                ? 'down'
                : 'flat';
        lastRealPrice = liveBar.close;
        updateHeaderPriceDom(liveBar.close, dir);

        // Update private candlesRef in place on same-bar ticks (avoids 2x O(N) 8,000-element array clones at 10-50Hz!)
        let mergedLiveBar = liveBar;
        let isRollover = false;
        if (curr.length === 0) {
          candlesRef.current = [liveBar];
          isRollover = true;
        } else {
          const last = curr[curr.length - 1];
          if (last.openTimeMs === liveBar.openTimeMs) {
            mergedLiveBar = mergeCandlePreservingRange(last, liveBar);
            curr[curr.length - 1] = mergedLiveBar;
          } else if (liveBar.openTimeMs > last.openTimeMs) {
            candlesRef.current = [...curr, liveBar].slice(-sharedLicenseManager.getMaxHistoricBars());
            isRollover = true;
          }
        }

        scheduleCanvasCandlePaint(mergedLiveBar);
        pendingReactBar = mergedLiveBar;
        scheduleReactFlush(isRollover);
      },
      {
        authToken: cloudState.token,
        getAuthToken: () => sharedCloudSyncClient.getState().token,
        onQuoteTick: (tick) => {
          if (cancelled || !Number.isFinite(tick.price) || tick.price <= 0) return;
          const tailClose = candlesRef.current.length > 0 ? candlesRef.current[candlesRef.current.length - 1].close : null;
          if (tailClose !== null && !isMobileLiveTickPlausible(tailClose, tick.price, activeSymbol)) {
            return;
          }
          const dir: 'up' | 'down' | 'flat' =
            lastRealPrice === null
              ? 'flat'
              : tick.price > lastRealPrice
                ? 'up'
                : tick.price < lastRealPrice
                  ? 'down'
                  : 'flat';
          lastRealPrice = tick.price;
          updateHeaderPriceDom(tick.price, dir);
          pendingQuoteTick = { price: tick.price, bid: tick.bid, ask: tick.ask };
          scheduleReactFlush(false);
        },
        onStateChange: (state, transport) => {
          if (cancelled) return;
          if (state === 'CONNECTED') {
            streamFailStreakRef.current = 0;
            setIsOnline(true);
            setFeedSource(transport === 'WEBSOCKET' ? 'Live Push WS' : 'Cloudflare Live');
          } else {
            streamFailStreakRef.current += 1;
            // Only flip global offline state when OS actually reports offline; transient WS endpoint
            // failovers must never lock out Option Chain, L2 Depth, or MTM pollers while online!
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
              setIsOnline(false);
            }
          }
        },
        onGapDetected: () => {
          if (cancelled || gapHealInFlight) return;
          const nowTs = Date.now();
          if (nowTs - lastGapHealMs < 8_000) return;
          lastGapHealMs = nowTs;
          gapHealInFlight = true;
          void fetchMobileOhlcCandles(
            activeSymbol,
            timeframe,
            effectiveWorkerUrl,
            INITIAL_CANDLE_LIMIT,
            undefined,
            undefined,
            abortController.signal,
          )
            .then((freshRes) => {
              if (cancelled || freshRes.candles.length === 0) return;
              const existing = candlesRef.current;
              const older = existing.filter((b) => b.openTimeMs < freshRes.candles[0].openTimeMs);
              const { merged: healedRaw } = mergeAndDedupeCandles(older, freshRes.candles, sharedLicenseManager.getMaxHistoricBars(), {
                timeframe,
                instrumentId: activeSymbol.id,
              });
              const healed = sanitizeAndAlignMobileCandles(healedRaw, activeSymbol, timeframe);
              if (healed.length === 0) return;
              cancelPendingCandleAnim();
              candlesRef.current = [...healed];
              const tail = healed[healed.length - 1];
              paintedOpenTimeMs = tail.openTimeMs;
              visualClose = tail.close;
              setCandles([...healed]);
              controllerRef.current?.setCandles(healed, {
                pricePrecision: activeSymbol.pricePrecision,
                pipSize: activeSymbol.pipSize,
                chartType: chartTypeRef.current,
              });
              controllerRef.current?.setIndicators(indicatorsRef.current, activeSymbol.provider);
              void saveCachedWebCandles(activeSymbol.id, timeframe, healed);
            })
            .catch(() => {
              // Non-fatal silent gap heal
            })
            .finally(() => {
              gapHealInFlight = false;
            });
        },
      },
    );

    void (async () => {
      // 1. Start IndexedDB cache & fresh network fetch IN PARALLEL (eliminates IDB-before-network waterfall!)
      const cachePromise = loadCachedWebCandles(activeSymbol.id, timeframe).catch(() => []);
      const networkPromise = fetchMobileOhlcCandles(
        activeSymbol,
        timeframe,
        effectiveWorkerUrl,
        INITIAL_CANDLE_LIMIT,
        undefined,
        undefined,
        abortController.signal,
      );

      let cachedBars: CanonicalCandle[] = [];
      try {
        const rawCached = await cachePromise;
        cachedBars = sanitizeAndAlignMobileCandles(rawCached, activeSymbol, timeframe);
        if (!cancelled && cachedBars.length > 0) {
          candlesRef.current = [...cachedBars];
          setCandles([...cachedBars]);
          controllerRef.current?.setCandles(cachedBars, {
            pricePrecision: activeSymbol.pricePrecision,
            pipSize: activeSymbol.pipSize,
            chartType: chartTypeRef.current,
            initialLogicalRange: latestViewportRange(cachedBars.length),
            forceInitialLogicalRange: true,
          });
          controllerRef.current?.setIndicators(indicatorsRef.current, activeSymbol.provider);
          setLoadingCandles(false);
          markMobileChartFirstRender(activeSymbol.symbol, cachedBars.length);
        }
      } catch {
        // Non-fatal cache miss
      }

      // 2. Await fresh latest candles from Cloudflare Edge / Binance
      try {
        const res = await networkPromise;
        if (cancelled) return;
        const olderCached =
          res.candles.length > 0
            ? cachedBars.filter((b) => b.openTimeMs < res.candles[0].openTimeMs)
            : cachedBars;
        const { merged: rawMerged } = mergeAndDedupeCandles(olderCached, res.candles, sharedLicenseManager.getMaxHistoricBars(), {
          timeframe,
          instrumentId: activeSymbol.id,
        });
        const merged = sanitizeAndAlignMobileCandles(rawMerged, activeSymbol, timeframe);
        if (
          merged.length > 0 &&
          lastRealPrice !== null &&
          Number.isFinite(lastRealPrice) &&
          lastRealPrice > 0 &&
          isMobileMarketOpen(activeSymbol)
        ) {
          const tail = merged[merged.length - 1];
          if (isMobileLiveTickPlausible(tail.close, lastRealPrice, activeSymbol)) {
            const activeBucketMs = alignMobileCandleBucketOpenMs(Date.now(), timeframe, activeSymbol);
            const tailAligned = alignMobileCandleBucketOpenMs(tail.openTimeMs, timeframe, activeSymbol);
            const tailCloseBoundary = getMobileCandleCloseTimeMs(tailAligned, timeframe, activeSymbol);
            const tfMs = timeframeToMobileMs(timeframe);
            if (activeBucketMs > tailAligned) {
              // Only append a new live bar when contiguous with tail (never stitch across a multi-bar hole!)
              if (activeBucketMs <= tailCloseBoundary + Math.max(tfMs * 0.5, 60_000)) {
                const openPx = tail.close > 0 ? tail.close : lastRealPrice;
                merged.push({
                  ...tail,
                  openTimeMs: activeBucketMs,
                  open: openPx,
                  high: Math.max(openPx, lastRealPrice),
                  low: Math.min(openPx, lastRealPrice),
                  close: lastRealPrice,
                  volume: 0,
                  isComplete: false,
                });
              }
            } else {
              merged[merged.length - 1] = {
                ...tail,
                openTimeMs: tailAligned,
                high: Math.max(tail.high, lastRealPrice),
                low: Math.min(tail.low, lastRealPrice),
                close: lastRealPrice,
              };
            }
          }
        }
        cancelPendingCandleAnim();
        candlesRef.current = [...merged];
        if (merged.length > 0) {
          const tail = merged[merged.length - 1];
          paintedOpenTimeMs = tail.openTimeMs;
          visualClose = tail.close;
        }
        setCandles([...merged]);
        setFeedSource(res.source === 'cloudflare_proxy' ? 'Cloudflare Edge' : 'Binance Live');
        controllerRef.current?.setCandles(merged, {
          pricePrecision: activeSymbol.pricePrecision,
          pipSize: activeSymbol.pipSize,
          chartType: chartTypeRef.current,
          initialLogicalRange: latestViewportRange(merged.length),
          forceInitialLogicalRange: true,
        });
        controllerRef.current?.resetPriceScale();
        controllerRef.current?.setIndicators(indicatorsRef.current, activeSymbol.provider);
        if (merged.length > 0) {
          markMobileChartFirstRender(activeSymbol.symbol, merged.length);
        }
        void saveCachedWebCandles(activeSymbol.id, timeframe, merged);
        hydrateUnlockTimer = window.setTimeout(() => {
          if (!cancelled && activeSeriesKeyRef.current === seriesKey) {
            isChartHydratedRef.current = true;
          }
        }, 450);

        if (merged.length > 0) {
          const last = merged[merged.length - 1];
          prevCloseRef.current = last.close;
          setAlertTargetPrice(last.close.toFixed(activeSymbol.pricePrecision));
          setLiveActiveQuote((prev) => ({
            price: prev?.price ?? last.close,
            bid: prev?.bid ?? null,
            ask: prev?.ask ?? null,
            changePct: prev?.changePct ?? watchlistQuotes[activeSymbol.id]?.changePct ?? null,
          }));
        }
      } catch (err) {
        if (!cancelled && !(err instanceof DOMException && err.name === 'AbortError')) {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            setIsOnline(false);
            setFeedError(null);
          } else {
            setFeedError(err instanceof Error ? err.message : 'Unable to load OHLC candles');
          }
        }
      } finally {
        if (!cancelled) setLoadingCandles(false);
      }
    })();

    return () => {
      cancelled = true;
      abortController.abort();
      backfillAbortRef.current?.abort();
      backfillAbortRef.current = null;
      if (hydrateUnlockTimer !== null) window.clearTimeout(hydrateUnlockTimer);
      if (animRafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(animRafId);
      }
      if (reactSyncTimer !== null && typeof window !== 'undefined') {
        window.clearTimeout(reactSyncTimer);
      }
      stopLive();
    };
  }, [isAuthenticated, vaultReady, activeSymbol.id, activeOptionFyersContract, timeframe, effectiveWorkerUrl, onlineReconnectTick, simModeActive, byoAuthTick]);

  // Build live snapshot dynamically at push time & run delta Two-Way Cloud Sync across Desktop, Web & Mobile
}
