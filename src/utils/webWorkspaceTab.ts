/**
 * Web Browser Multi-Tab Workspace Launcher.
 *
 * In the browser runtime (`app.tradingiceberg.com`), the browser itself provides
 * native top tabs, so we hide the desktop in-app `TitleBar` and open dedicated
 * workspace tools (Option Chain, Market Scanner, Trading Journal, Economic
 * Calendar, CFTC COT Report) in clean browser tabs via `?view=...`.
 *
 * Desktop Electron (`!window.insiderview?.__isWebRuntime`) is unaffected and
 * continues using its native in-app upper tab bar.
 */

export type WebWorkspaceView = 'option-chain' | 'scanner' | 'journal' | 'calendar' | 'cot';

export function isWebBrowserRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean(window.insiderview?.__isWebRuntime);
}

const DEDICATED_WEB_VIEWS = new Set(['option-chain', 'scanner', 'journal', 'calendar', 'cot']);

/**
 * True when running in the Web Browser on the root Chart URL (NO `?view=...`,
 * NO `?openOptionChain=1`, NO `?popout=1`). In this context dedicated workspaces
 * (Option Chain, Scanner, Journal, Calendar, COT) always open in their own native
 * browser tabs and must never hijack or replace the root Chart tab via localStorage
 * or Cloud Sync hydration.
 */
export function isWebRootChartTabContext(): boolean {
  if (!isWebBrowserRuntime()) return false;
  try {
    const sp = new URLSearchParams(window.location.search || '');
    if (sp.get('popout') === '1' || sp.get('openOptionChain') === '1') return false;
    const v = (sp.get('view') || '').trim().toLowerCase();
    return !DEDICATED_WEB_VIEWS.has(v);
  } catch {
    return true;
  }
}

export function buildWorkspaceBrowserTabUrl(
  view: WebWorkspaceView,
  extraParams?: Record<string, string | undefined>,
): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://app.tradingiceberg.com';
  const pathname =
    typeof window !== 'undefined' && window.location?.pathname
      ? window.location.pathname
      : '/';
  const url = new URL(pathname, origin);
  url.searchParams.set('view', view);
  if (extraParams) {
    for (const [k, v] of Object.entries(extraParams)) {
      if (v && v.trim()) {
        url.searchParams.set(k, v.trim());
      }
    }
  }
  return url.toString();
}

function triggerAnchorNewTab(targetUrl: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  try {
    const a = document.createElement('a');
    a.href = targetUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return true;
  } catch {
    return false;
  }
}

export function buildOptionChainBrowserTabParams(
  activeInst?: { id?: string; symbol?: string; baseCurrency?: string; dataProvider?: string; providerSymbol?: string } | null,
  fallbackSymbol?: string | null,
  fallbackInstrumentId?: string | null,
): Record<string, string> {
  const instProv = (activeInst?.dataProvider || '').toUpperCase();
  const idAndSym = activeInst
    ? `${activeInst.id || ''} ${activeInst.symbol || ''} ${activeInst.providerSymbol || ''}`.toUpperCase()
    : `${fallbackInstrumentId || ''} ${fallbackSymbol || ''}`.toUpperCase();
  const isBse = idAndSym.includes('BSE:') || idAndSym.includes('SENSEX') || idAndSym.includes('BANKEX');
  const rawSym = String(activeInst?.baseCurrency || activeInst?.symbol || fallbackSymbol || '').trim();
  const clean = rawSym
    .toUpperCase()
    .replace(/^.*:/, '')
    .replace(/^(?:B-|NSE_|BSE_)/, '')
    .replace(/[-_]?EQ$/i, '')
    .replace(/(?:USDT|USD)$/i, '')
    .replace(/\s+/g, '');
  const underlying =
    clean === 'NIFTY50'
      ? 'NIFTY'
      : clean === 'NIFTYBANK'
        ? 'BANKNIFTY'
        : clean;
  const looksIndianIndex = /^(?:NIFTY|BANKNIFTY|FINNIFTY|MIDCPNIFTY|NIFTYNXT50)$/.test(underlying);
  const isNse = Boolean(
    !isBse &&
      (instProv === 'FYERS' ||
        instProv === 'NSE' ||
        idAndSym.includes('NSE:') ||
        idAndSym.includes('FYERS:') ||
        looksIndianIndex),
  );
  return {
    underlying: underlying || (isNse ? 'NIFTY' : 'BTC'),
    provider: isNse ? 'NSE' : 'COINDCX',
    ...(rawSym ? { symbol: rawSym } : {}),
  };
}

export function openWorkspaceInNewBrowserTab(
  view: WebWorkspaceView,
  extraParams?: Record<string, string | undefined>,
): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    const targetUrl = buildWorkspaceBrowserTabUrl(view, extraParams);
    if (typeof window.open === 'function') {
      // Always use `_blank` (never a reusable named target) so a tab whose `window.name`
      // was previously set to a workspace can never overwrite the current chart tab.
      const opened = window.open(targetUrl, '_blank');
      if (opened) {
        try {
          opened.focus();
        } catch {
          // ignore cross-context focus restrictions
        }
        return true;
      }
    }
    return triggerAnchorNewTab(targetUrl);
  } catch {
    // fall through
  }
  return false;
}

export function buildChartBrowserTabUrl(params: {
  instrumentId?: string;
  symbol?: string;
  exchange?: string;
  timeframe?: string;
  chartType?: string;
}): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://app.tradingiceberg.com';
  const pathname =
    typeof window !== 'undefined' && window.location?.pathname
      ? window.location.pathname
      : '/';
  const url = new URL(pathname, origin);
  if (params.instrumentId) url.searchParams.set('instrumentId', params.instrumentId);
  if (params.symbol) url.searchParams.set('symbol', params.symbol);
  if (params.exchange) url.searchParams.set('exchange', params.exchange);
  if (params.timeframe) url.searchParams.set('timeframe', params.timeframe);
  if (params.chartType) url.searchParams.set('chartType', params.chartType);
  return url.toString();
}

export function buildMultiChartBrowserTabUrl(params: {
  layout: '2h' | '2v' | '3l' | '3c' | '4x';
  timeframe?: string;
  exchange?: string;
  replay?: boolean;
  charts: ReadonlyArray<{ instrumentId: string; symbol: string }>;
}): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://app.tradingiceberg.com';
  const pathname =
    typeof window !== 'undefined' && window.location?.pathname
      ? window.location.pathname
      : '/';
  const url = new URL(pathname, origin);
  url.searchParams.set('layout', params.layout);
  if (params.timeframe) url.searchParams.set('timeframe', params.timeframe);
  if (params.exchange) url.searchParams.set('exchange', params.exchange);
  if (params.replay) url.searchParams.set('replay', '1');
  params.charts.slice(0, 4).forEach((ch, idx) => {
    url.searchParams.set(`chart${idx + 1}`, `${ch.instrumentId}|${ch.symbol}`);
  });
  return url.toString();
}

export function openMultiChartInNewBrowserTab(params: {
  layout: '2h' | '2v' | '3l' | '3c' | '4x';
  timeframe?: string;
  exchange?: string;
  replay?: boolean;
  charts: ReadonlyArray<{ instrumentId: string; symbol: string }>;
}): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const targetUrl = buildMultiChartBrowserTabUrl(params);
    if (typeof window.open === 'function') {
      const opened = window.open(targetUrl, '_blank');
      if (opened) {
        try {
          opened.focus();
        } catch {
          // ignore
        }
        return true;
      }
    }
    return triggerAnchorNewTab(targetUrl);
  } catch {
    return false;
  }
}

/**
 * Opens a chart (including an option contract strike chart) in a new native browser tab
 * when running in the Web Browser runtime. Never passes popup window features (`width`/`height`)
 * so browsers open a clean tab rather than a popup window.
 */
export function openChartInNewBrowserTab(params: {
  instrumentId?: string;
  symbol?: string;
  exchange?: string;
  timeframe?: string;
  chartType?: string;
}): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    const targetUrl = buildChartBrowserTabUrl(params);
    if (typeof window.open === 'function') {
      const opened = window.open(targetUrl, '_blank');
      if (opened) {
        try {
          opened.focus();
        } catch {
          // ignore cross-context focus restrictions
        }
        return true;
      }
    }
    return triggerAnchorNewTab(targetUrl);
  } catch {
    // fall through to caller fallback
  }
  return false;
}
