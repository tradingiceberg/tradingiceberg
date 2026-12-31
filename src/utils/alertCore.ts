import { computeFibChannelPrices } from '../chart-engine/drawing-tools';
import type {
  AlertTrendlineAnchor,
  PriceAlertCondition,
  PriceAlertItem,
  TelegramAlertConfig,
} from '../types/market';

/**
 * Evaluates the exact price of a sloped trendline or ray at timestamp `timeSec`.
 */
export function interpolateTrendlinePriceAtTime(
  anchor: AlertTrendlineAnchor | undefined,
  timeSec: number,
): number | null {
  if (!anchor || !Number.isFinite(timeSec)) return null;
  const { timeSec1, price1, timeSec2, price2 } = anchor;
  if (
    !Number.isFinite(timeSec1) ||
    !Number.isFinite(price1) ||
    !Number.isFinite(timeSec2) ||
    !Number.isFinite(price2)
  ) {
    return null;
  }
  const dt = timeSec2 - timeSec1;
  if (Math.abs(dt) < 1e-6) {
    return price1 > 0 ? price1 : null;
  }
  const slope = (price2 - price1) / dt;
  const projected = price1 + slope * (timeSec - timeSec1);
  return Number.isFinite(projected) && projected > 0 ? projected : null;
}

/**
 * Evaluates exact upper & lower Parallel Channel boundaries at timestamp `timeSec`,
 * supporting both Linear and Logarithmic price scales.
 */
export function interpolateChannelBoundsAtTime(
  anchor: AlertTrendlineAnchor | undefined,
  timeSec: number,
): { upper: number; lower: number; base: number; opp: number } | null {
  if (!anchor || !Number.isFinite(timeSec)) return null;
  const { timeSec1, price1, timeSec2, price2, timeSec3, price3, isLogScale } = anchor;
  if (
    !Number.isFinite(timeSec1) ||
    !Number.isFinite(price1) ||
    !Number.isFinite(timeSec2) ||
    !Number.isFinite(price2) ||
    typeof timeSec3 !== 'number' ||
    typeof price3 !== 'number' ||
    !Number.isFinite(timeSec3) ||
    !Number.isFinite(price3)
  ) {
    return null;
  }
  const oppPrices = computeFibChannelPrices(
    { timeSec: timeSec1, price: price1 },
    { timeSec: timeSec2, price: price2 },
    { timeSec: timeSec3, price: price3 },
    1,
    false,
    Boolean(isLogScale),
  );
  if (!oppPrices) return null;
  const dt = timeSec2 - timeSec1;
  let base: number;
  let opp: number;
  if (Math.abs(dt) < 1e-6) {
    base = price1;
    opp = oppPrices.pr0;
  } else if (isLogScale && price1 > 0 && price2 > 0 && oppPrices.pr0 > 0 && oppPrices.pr1 > 0) {
    const t = (timeSec - timeSec1) / dt;
    const eBase = Math.log(price1) + (Math.log(price2) - Math.log(price1)) * t;
    const eOpp = Math.log(oppPrices.pr0) + (Math.log(oppPrices.pr1) - Math.log(oppPrices.pr0)) * t;
    if (!Number.isFinite(eBase) || !Number.isFinite(eOpp) || Math.abs(eBase) > 300 || Math.abs(eOpp) > 300) {
      return null;
    }
    base = Math.exp(eBase);
    opp = Math.exp(eOpp);
  } else {
    const t = (timeSec - timeSec1) / dt;
    base = price1 + (price2 - price1) * t;
    opp = oppPrices.pr0 + (oppPrices.pr1 - oppPrices.pr0) * t;
  }
  if (!Number.isFinite(base) || !Number.isFinite(opp) || base <= 0 || opp <= 0) return null;
  return {
    upper: Math.max(base, opp),
    lower: Math.min(base, opp),
    base,
    opp,
  };
}

export function checkConditionTriggered(
  condition: PriceAlertCondition,
  prevValue: number,
  currentValue: number,
  targetValue: number,
): boolean {
  if (
    !Number.isFinite(prevValue) ||
    !Number.isFinite(currentValue) ||
    !Number.isFinite(targetValue)
  ) {
    return false;
  }
  switch (condition) {
    case 'crossing':
      return (
        (prevValue < targetValue && currentValue >= targetValue) ||
        (prevValue > targetValue && currentValue <= targetValue)
      );
    case 'crossing_up':
      return prevValue < targetValue && currentValue >= targetValue;
    case 'crossing_down':
      return prevValue > targetValue && currentValue <= targetValue;
    case 'greater_than':
      return currentValue >= targetValue;
    case 'less_than':
      return currentValue <= targetValue;
    default:
      return false;
  }
}

const TELEGRAM_TOKEN_RE = /^[A-Za-z0-9:_-]{4,160}$/;
const TELEGRAM_CHAT_ID_RE = /^(?:-?\d+|@[A-Za-z0-9_]{5,})$/;
const TELEGRAM_MIN_CHAT_GAP_MS = 1_050;
const telegramChatQueues = new Map<string, Promise<void>>();
const telegramLastSentByChat = new Map<string, number>();

function enqueueTelegramChatSend<T>(chatKey: string, task: () => Promise<T>): Promise<T> {
  const prev = telegramChatQueues.get(chatKey) ?? Promise.resolve();
  let release!: () => void;
  const nextGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => nextGate);
  telegramChatQueues.set(chatKey, chained);

  return prev.then(async () => {
    try {
      const lastMs = telegramLastSentByChat.get(chatKey) ?? 0;
      const waitMs = TELEGRAM_MIN_CHAT_GAP_MS - (Date.now() - lastMs);
      if (waitMs > 0) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
      const res = await task();
      telegramLastSentByChat.set(chatKey, Date.now());
      return res;
    } finally {
      release();
      if (telegramChatQueues.get(chatKey) === chained) {
        telegramChatQueues.delete(chatKey);
      }
    }
  });
}

export async function sendTelegramAlertMessage(
  botToken: string,
  chatId: string,
  text: string,
): Promise<{ ok: boolean; error?: string }> {
  const token = botToken.trim();
  const chat = chatId.trim();
  if (!token || !chat) {
    return { ok: false, error: 'Missing Telegram Bot Token or Chat ID' };
  }
  if (!TELEGRAM_TOKEN_RE.test(token)) {
    return { ok: false, error: 'Invalid Telegram Bot Token format' };
  }
  if (!TELEGRAM_CHAT_ID_RE.test(chat)) {
    return { ok: false, error: 'Invalid Telegram Chat ID format' };
  }
  if (typeof fetch !== 'function') {
    return { ok: false, error: 'Fetch API unavailable' };
  }

  const safeText = String(text || '').slice(0, 4096);
  // Validated token preserves literal ':' required by Telegram Bot API (encodeURIComponent breaks @BotFather tokens!)
  const url = `https://api.telegram.org/bot${token}/sendMessage`;

  const attemptSend = async (allowRetry429: boolean): Promise<{ ok: boolean; error?: string }> => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chat,
          text: safeText,
          disable_web_page_preview: true,
        }),
        signal: controller?.signal,
      });

      let parsedBody: { ok?: boolean; description?: string; parameters?: { retry_after?: number } } | null = null;
      if (typeof res.json === 'function') {
        try {
          parsedBody = (await res.json()) as {
            ok?: boolean;
            description?: string;
            parameters?: { retry_after?: number };
          };
        } catch {
          parsedBody = null;
        }
      }

      if (res.status === 429 && allowRetry429) {
        const retrySec = Math.max(1, Math.min(5, Number(parsedBody?.parameters?.retry_after ?? 1)));
        await new Promise((r) => setTimeout(r, retrySec * 1000));
        return attemptSend(false);
      }

      if (!res.ok) {
        return {
          ok: false,
          error: parsedBody?.description
            ? `Telegram HTTP ${res.status}: ${parsedBody.description}`
            : `Telegram HTTP ${res.status}`,
        };
      }
      if (parsedBody && parsedBody.ok === false) {
        return { ok: false, error: parsedBody.description || 'Telegram API rejected message' };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Telegram request failed' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  return enqueueTelegramChatSend(chat, () => attemptSend(true));
}

export async function dispatchAlertNotifications(
  alert: PriceAlertItem,
  currentPrice: number,
  telegramConfig: TelegramAlertConfig,
  extraDetail?: string,
): Promise<{ desktopSent: boolean; telegramOk?: boolean; telegramError?: string }> {
  const title = `TradingIceberg Alert · ${alert.symbol}`;
  const body =
    alert.message ||
    `${alert.displayName} triggered @ ${currentPrice}${extraDetail ? ` (${extraDetail})` : ''}`;

  let desktopSent = false;
  if (
    alert.sendDesktopNotification !== false &&
    typeof window !== 'undefined' &&
    typeof Notification !== 'undefined' &&
    Notification.permission === 'granted'
  ) {
    try {
      new Notification(title, { body });
      desktopSent = true;
    } catch {
      desktopSent = false;
    }
  }

  if (alert.sendTelegram && telegramConfig.enabled && telegramConfig.botToken && telegramConfig.chatId) {
    const tgText = `🔔 ${title}\n${body}\nPrice: ${currentPrice}${extraDetail ? `\nDetail: ${extraDetail}` : ''}`;
    const tgRes = await sendTelegramAlertMessage(
      telegramConfig.botToken,
      telegramConfig.chatId,
      tgText,
    );
    return {
      desktopSent,
      telegramOk: tgRes.ok,
      telegramError: tgRes.error,
    };
  }

  return { desktopSent };
}
