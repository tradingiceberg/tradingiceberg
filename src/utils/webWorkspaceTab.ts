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
