import { computeIndicatorSeries } from '../chart-engine/indicators';
import type {
  CanonicalCandle,
  IndicatorConfig,
  PriceAlertItem,
} from '../types/market';
import {
  checkConditionTriggered,
  dispatchAlertNotifications,
  interpolateChannelBoundsAtTime,
  interpolateTrendlinePriceAtTime,
  sendTelegramAlertMessage,
} from './alertCore';

export {
  checkConditionTriggered,
  dispatchAlertNotifications,
  interpolateChannelBoundsAtTime,
  interpolateTrendlinePriceAtTime,
  sendTelegramAlertMessage,
};

export interface IndicatorAlertEvaluation {
  triggered: boolean;
  currentValue: number | null;
  referenceValue: number | null;
  detail: string;
}

const INDICATOR_REPEAT_COOLDOWN_MS = 60_000;

/**
 * Evaluates technical indicator alert rules (RSI, EMA, VWAP, Supertrend, MACD)
 * on the active symbol's canonical candles, enforcing a 60s cooldown on repeat
 * `every_time` triggers so forming-bar ticks cannot spam Desktop/Telegram alerts.
 */
export function evaluateIndicatorAlertCondition(
  alert: PriceAlertItem,
  candles: readonly CanonicalCandle[],
  nowMs = Date.now(),
): IndicatorAlertEvaluation {
  const kind = alert.sourceKind;
  if (
    !kind ||
    kind === 'price' ||
    kind === 'drawing_trendline' ||
    kind === 'drawing_channel' ||
    candles.length < 3
  ) {
    return { triggered: false, currentValue: null, referenceValue: null, detail: '' };
  }
  const lastTrig = Number(alert.triggeredAtMs ?? 0);
  if (
    alert.triggerMode === 'every_time' &&
    Number.isFinite(lastTrig) &&
    lastTrig > 0 &&
    nowMs - lastTrig < INDICATOR_REPEAT_COOLDOWN_MS
  ) {
    return { triggered: false, currentValue: null, referenceValue: null, detail: 'cooldown_active' };
  }

  const period = Math.max(2, Math.min(200, Math.round(alert.indicatorPeriod ?? 14)));
  const lastCandle = candles[candles.length - 1];
  const prevCandle = candles[candles.length - 2];

  if (kind === 'indicator_rsi') {
    const cfg: IndicatorConfig = {
      id: '__alert_rsi__',
      typeId: 'rsi',
      name: `RSI (${period})`,
      enabled: true,
      color: '#EC4899',
      params: { period },
    };
    const res = computeIndicatorSeries(candles, cfg);
    const pts = res?.lines[0]?.data ?? [];
    if (pts.length < 2) return { triggered: false, currentValue: null, referenceValue: null, detail: '' };
    const curr = pts[pts.length - 1].value;
    const prev = alert.lastEvaluatedIndicatorValue ?? pts[pts.length - 2].value;
    const threshold = Number.isFinite(alert.indicatorThreshold)
      ? Number(alert.indicatorThreshold)
      : alert.targetPrice > 0 && alert.targetPrice <= 100
        ? alert.targetPrice
        : 70;
    const triggered = checkConditionTriggered(alert.condition, prev, curr, threshold);
    return {
      triggered,
      currentValue: curr,
      referenceValue: threshold,
      detail: `RSI(${period})=${curr.toFixed(2)} vs ${threshold}`,
    };
  }

  if (kind === 'indicator_ema') {
    const emaPeriod = Math.max(2, Math.min(300, Math.round(alert.indicatorPeriod ?? 20)));
    const cfg: IndicatorConfig = {
      id: '__alert_ema__',
      typeId: 'ema',
      name: `EMA (${emaPeriod})`,
      enabled: true,
      color: '#2962FF',
      params: { period: emaPeriod },
    };
    const res = computeIndicatorSeries(candles, cfg);
    const pts = res?.lines[0]?.data ?? [];
    if (pts.length < 2) return { triggered: false, currentValue: null, referenceValue: null, detail: '' };
    const currEma = pts[pts.length - 1].value;
    const prevEma = pts[pts.length - 2].value;
    const prevDiff = prevCandle.close - prevEma;
    const currDiff = lastCandle.close - currEma;
    const triggered = checkConditionTriggered(alert.condition, prevDiff, currDiff, 0);
    return {
      triggered,
      currentValue: currEma,
      referenceValue: lastCandle.close,
      detail: `Price ${lastCandle.close.toFixed(2)} vs EMA(${emaPeriod}) ${currEma.toFixed(2)}`,
    };
  }

  if (kind === 'indicator_vwap') {
    const cfg: IndicatorConfig = {
      id: '__alert_vwap__',
      typeId: 'vwap',
      name: 'VWAP',
      enabled: true,
      color: '#06B6D4',
      params: {},
    };
    const res = computeIndicatorSeries(candles, cfg);
    const pts = res?.lines[0]?.data ?? [];
    if (pts.length < 2) return { triggered: false, currentValue: null, referenceValue: null, detail: '' };
    const currVwap = pts[pts.length - 1].value;
    const prevVwap = pts[pts.length - 2].value;
    const prevDiff = prevCandle.close - prevVwap;
    const currDiff = lastCandle.close - currVwap;
    const triggered = checkConditionTriggered(alert.condition, prevDiff, currDiff, 0);
    return {
      triggered,
      currentValue: currVwap,
      referenceValue: lastCandle.close,
      detail: `Price ${lastCandle.close.toFixed(2)} vs VWAP ${currVwap.toFixed(2)}`,
    };
  }

  if (kind === 'indicator_supertrend') {
    const stPeriod = Math.max(2, Math.min(100, Math.round(alert.indicatorPeriod ?? 10)));
    const stMult = Number.isFinite(alert.indicatorThreshold) && Number(alert.indicatorThreshold) > 0
      ? Number(alert.indicatorThreshold)
      : 3;
    const cfg: IndicatorConfig = {
      id: '__alert_st__',
      typeId: 'supertrend',
      name: `Supertrend (${stPeriod}, ${stMult})`,
      enabled: true,
      color: '#10B981',
      params: { period: stPeriod, multiplier: stMult },
    };
    const res = computeIndicatorSeries(candles, cfg);
    const pts = res?.lines[0]?.data ?? [];
    if (pts.length < 2) return { triggered: false, currentValue: null, referenceValue: null, detail: '' };
    const currSt = pts[pts.length - 1].value;
    const prevSt = pts[pts.length - 2].value;
    const prevDiff = prevCandle.close - prevSt;
    const currDiff = lastCandle.close - currSt;
    const triggered = checkConditionTriggered(alert.condition, prevDiff, currDiff, 0);
    return {
      triggered,
      currentValue: currSt,
      referenceValue: lastCandle.close,
      detail: `Supertrend(${stPeriod},${stMult}) ${currDiff >= 0 ? 'Bullish' : 'Bearish'} @ ${currSt.toFixed(2)}`,
    };
  }

  if (kind === 'indicator_macd') {
    const cfg: IndicatorConfig = {
      id: '__alert_macd__',
      typeId: 'macd',
      name: 'MACD (12, 26, 9)',
      enabled: true,
      color: '#2962FF',
      params: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 },
    };
    const res = computeIndicatorSeries(candles, cfg);
    const macdPts = res?.lines.find((l) => l.key === 'main')?.data ?? [];
    const sigPts = res?.lines.find((l) => l.key === 'signal')?.data ?? [];
    if (macdPts.length < 2 || sigPts.length < 2) {
      return { triggered: false, currentValue: null, referenceValue: null, detail: '' };
    }
    const currSpread = macdPts[macdPts.length - 1].value - sigPts[sigPts.length - 1].value;
    const prevSpread = macdPts[macdPts.length - 2].value - sigPts[sigPts.length - 2].value;
    const triggered = checkConditionTriggered(alert.condition, prevSpread, currSpread, 0);
    return {
      triggered,
      currentValue: currSpread,
      referenceValue: 0,
      detail: `MACD-Signal spread=${currSpread.toFixed(4)}`,
    };
  }

  if (kind === 'indicator_52w_hl') {
    const lookbackWeeks = Math.max(4, Math.min(156, Math.round(alert.indicatorPeriod ?? 52)));
    const cutoffMs = lastCandle.openTimeMs - lookbackWeeks * 7 * 86_400_000;
    // Compute prior rolling High / Low strictly excluding the forming last candle
    let priorHigh = -Infinity;
    let priorLow = Infinity;
    for (let i = 0; i < candles.length - 1; i += 1) {
      const c = candles[i];
      if (c.openTimeMs >= cutoffMs) {
        if (c.high > priorHigh) priorHigh = c.high;
        if (c.low < priorLow) priorLow = c.low;
      }
    }
    if (!Number.isFinite(priorHigh) || !Number.isFinite(priorLow)) {
      // Fallback to all prior candles when chart history is shorter than lookbackWeeks
      for (let i = 0; i < candles.length - 1; i += 1) {
        if (candles[i].high > priorHigh) priorHigh = candles[i].high;
        if (candles[i].low < priorLow) priorLow = candles[i].low;
      }
    }
    if (!Number.isFinite(priorHigh) || !Number.isFinite(priorLow)) {
      return { triggered: false, currentValue: null, referenceValue: null, detail: '' };
    }
    const prevClose = prevCandle.close;
    const currClose = lastCandle.close;
    const hitHigh =
      (alert.condition === 'crossing_up' || alert.condition === 'greater_than' || alert.condition === 'crossing') &&
      checkConditionTriggered(alert.condition === 'crossing' ? 'crossing_up' : alert.condition, prevClose, currClose, priorHigh);
    const hitLow =
      (alert.condition === 'crossing_down' || alert.condition === 'less_than' || alert.condition === 'crossing') &&
      checkConditionTriggered(alert.condition === 'crossing' ? 'crossing_down' : alert.condition, prevClose, currClose, priorLow);
    const triggered = hitHigh || hitLow;
    return {
      triggered,
      currentValue: currClose,
      referenceValue: hitLow && !hitHigh ? priorLow : priorHigh,
      detail: hitHigh
        ? `New ${lookbackWeeks}W High Breakout @ ${currClose.toFixed(2)} (prev ${priorHigh.toFixed(2)})`
        : hitLow
          ? `New ${lookbackWeeks}W Low Breakdown @ ${currClose.toFixed(2)} (prev ${priorLow.toFixed(2)})`
          : `${lookbackWeeks}W Range ${priorLow.toFixed(2)}–${priorHigh.toFixed(2)}`,
    };
  }

  return { triggered: false, currentValue: null, referenceValue: null, detail: '' };
}
