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

export function buildOptionChainBrowserTabParams(
  activeInst?: { id?: string; symbol?: string; baseCurrency?: string; dataProvider?: string; providerSymbol?: string } | null,
  fallbackSymbol?: string | null,
): Record<string, string> {
  const instProv = (activeInst?.dataProvider || '').toUpperCase();
  const idAndSym = activeInst
    ? `${activeInst.id || ''} ${activeInst.symbol || ''} ${activeInst.providerSymbol || ''}`.toUpperCase()
    : String(fallbackSymbol || '').toUpperCase();
  const isBse = idAndSym.includes('BSE:') || idAndSym.includes('SENSEX') || idAndSym.includes('BANKEX');
  const isNse = Boolean((instProv === 'FYERS' || instProv === 'NSE' || idAndSym.includes('NSE:')) && !isBse);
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
        : clean || (isNse ? 'NIFTY' : 'BTC');
  return {
    underlying,
    provider: isNse ? 'NSE' : 'COINDCX',
    ...(rawSym ? { symbol: rawSym } : {}),
  };
}

export function openWorkspaceInNewBrowserTab(
  view: WebWorkspaceView,
  extraParams?: Record<string, string | undefined>,
): boolean {
  if (typeof window === 'undefined' || typeof window.open !== 'function') {
    return false;
  }
  try {
    const url = new URL(window.location.pathname || '/', window.location.origin);
    url.searchParams.set('view', view);
    if (extraParams) {
      for (const [k, v] of Object.entries(extraParams)) {
        if (v && v.trim()) {
          url.searchParams.set(k, v.trim());
        }
      }
    }
    const targetName = `ti_workspace_${view}`;
    const opened = window.open(url.toString(), targetName);
    if (opened) {
      try {
        opened.focus();
      } catch {
        // ignore cross-context focus restrictions
      }
      return true;
    }
  } catch {
    // fall through to same-tab fallback
  }
  return false;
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
  if (typeof window === 'undefined' || typeof window.open !== 'function') {
    return false;
  }
  try {
    const url = new URL(window.location.pathname || '/', window.location.origin);
    if (params.instrumentId) url.searchParams.set('instrumentId', params.instrumentId);
    if (params.symbol) url.searchParams.set('symbol', params.symbol);
    if (params.exchange) url.searchParams.set('exchange', params.exchange);
    if (params.timeframe) url.searchParams.set('timeframe', params.timeframe);
    if (params.chartType) url.searchParams.set('chartType', params.chartType);
    const opened = window.open(url.toString(), '_blank');
    if (opened) {
      try {
        opened.focus();
      } catch {
        // ignore cross-context focus restrictions
      }
      return true;
    }
  } catch {
    // fall through to caller fallback
  }
  return false;
}
