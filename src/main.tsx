import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import { ErrorBoundary } from './components/common/ErrorBoundary';

const isWebRuntime =
  typeof window !== 'undefined' &&
  !(window as unknown as { insiderview?: unknown }).insiderview;

const usePhoneShell =
  isWebRuntime &&
  typeof window !== 'undefined' &&
  window.innerWidth < 768 &&
  new URLSearchParams(window.location.search).get('mode') !== 'desktop';

const CHUNK_RELOAD_KEY = 'insiderview:chunk-reload-ts';

const STALE_CHUNK_ERR_RE =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Failed to load module script|MIME type|Unable to preload CSS|ChunkLoadError|Loading chunk/i;

function triggerStaleBuildRecovery(): boolean {
  if (!isWebRuntime || typeof window === 'undefined') return false;
  // Never wipe PWA CacheStorage or reload while offline — doing so strands offline users on a blank page
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  try {
    const last = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY) || '0');
    if (last && Date.now() - last <= 15_000) {
      return false;
    }
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    // If sessionStorage is unavailable/blocked, refuse automatic reload to prevent an infinite reload loop
    return false;
  }

  let reloaded = false;
  const doReload = () => {
    if (reloaded) return;
    reloaded = true;
    window.location.reload();
  };
  const tasks: Promise<unknown>[] = [];
  try {
    const cacheStorage = typeof caches !== 'undefined' ? caches : null;
    if (cacheStorage && typeof cacheStorage.keys === 'function') {
      tasks.push(
        cacheStorage
          .keys()
          .then((keys) => Promise.all(keys.map((k) => cacheStorage.delete(k))))
          .catch(() => undefined),
      );
    }
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      tasks.push(
        navigator.serviceWorker
          .getRegistrations()
          .then((regs) =>
            Promise.all(
              regs.map((reg) => {
                if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
                return reg.update().catch(() => undefined);
              }),
            ),
          )
          .catch(() => undefined),
      );
    }
  } catch {
    // Fall through to reload
  }

  if (tasks.length > 0) {
    const safetyTimer = window.setTimeout(doReload, 1500);
    Promise.all(tasks).finally(() => {
      window.clearTimeout(safetyTimer);
      doReload();
    });
  } else {
    doReload();
  }
  return true;
}

// Kick off WebBridge module load immediately at entry evaluation (parallel with React hydration &
// preloaded desktopEntry bytes) so DesktopEntry never stalls on a second network waterfall.
let webBridgeReadyPromise: Promise<void> | null =
  isWebRuntime && !usePhoneShell
    ? import('./web/installWebBridge')
        .then((m) => {
          if (m && typeof m.installWebBridgeIfNeeded === 'function') {
            m.installWebBridgeIfNeeded();
          }
        })
        .catch(() => {
          // Allow DesktopEntry to retry cleanly instead of emitting an unhandled rejection
          webBridgeReadyPromise = null;
        })
    : null;

// Load browser WebBridge strictly on Web runtimes BEFORE App/store/services evaluate;
// Electron Desktop skips loading and parsing the web-bridge chunk entirely.
const DesktopEntry = lazy(async () => {
  try {
    if (webBridgeReadyPromise) {
      await webBridgeReadyPromise;
    }
    if (isWebRuntime && !webBridgeReadyPromise) {
      const bridgeMod = await import('./web/installWebBridge');
      if (bridgeMod && typeof bridgeMod.installWebBridgeIfNeeded === 'function') {
        bridgeMod.installWebBridgeIfNeeded();
      }
    }
    const mod = await import('./desktopEntry');
    if (!mod || typeof mod.default !== 'function') {
      if (triggerStaleBuildRecovery()) {
        return new Promise<never>(() => {});
      }
      throw new Error('A newer version of TradingIceberg was deployed. Click Restore & Reload to refresh.');
    }
    return mod;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (STALE_CHUNK_ERR_RE.test(msg) && triggerStaleBuildRecovery()) {
      return new Promise<never>(() => {});
    }
    throw err;
  }
});
const MobileWebEntry = lazy(async () => {
  try {
    const m = await import('./mobile/MobileWebEntry');
    if (!m || typeof m.MobileWebEntry !== 'function') {
      if (triggerStaleBuildRecovery()) {
        return new Promise<never>(() => {});
      }
      throw new Error('A newer version of TradingIceberg was deployed. Click Restore & Reload to refresh.');
    }
    return { default: m.MobileWebEntry };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (STALE_CHUNK_ERR_RE.test(msg) && triggerStaleBuildRecovery()) {
      return new Promise<never>(() => {});
    }
    throw err;
  }
});

if (isWebRuntime && typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    const payload = (event as Event & { payload?: unknown }).payload;
    const msg =
      payload instanceof Error
        ? `${payload.name}: ${payload.message}`
        : String(payload ?? '');
    // Let JS dynamic imports flow through lazyWithRetry + PanelErrorBoundary / DesktopEntry catch
    // so calling event.preventDefault() never turns __vitePreload into `undefined`.
    // Only intercept standalone CSS preload failures here.
    if (/Unable to preload CSS/i.test(msg) && triggerStaleBuildRecovery()) {
      event.preventDefault();
    }
  });
}

if (isWebRuntime && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  let pendingUpdateWorker: ServiceWorker | null = null;
  let swReloadTriggered = false;
  const hadInitialController = Boolean(navigator.serviceWorker.controller);

  const applyPendingUpdateWhenHidden = () => {
    if (document.hidden && pendingUpdateWorker) {
      pendingUpdateWorker.postMessage({ type: 'SKIP_WAITING' });
    }
  };
  document.addEventListener('visibilitychange', applyPendingUpdateWhenHidden);

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // Only reload when upgrading an existing controller AND respect the shared reload cooldown
    if (!hadInitialController || swReloadTriggered) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (!document.hidden && pendingUpdateWorker) {
      window.dispatchEvent(
        new CustomEvent('insiderview:web-update-ready', {
          detail: {
            applyNow: () => window.location.reload(),
          },
        }),
      );
      return;
    }
    try {
      const last = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY) || '0');
      if (last && Date.now() - last < 15_000) return;
      window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
    } catch {
      return;
    }
    swReloadTriggered = true;
    window.location.reload();
  });

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        const trackInstalling = (worker: ServiceWorker | null) => {
          if (!worker) return;
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
              pendingUpdateWorker = worker;
              window.dispatchEvent(
                new CustomEvent('insiderview:web-update-ready', {
                  detail: {
                    applyNow: () => worker.postMessage({ type: 'SKIP_WAITING' }),
                  },
                }),
              );
            }
          });
        };
        if (reg.waiting && navigator.serviceWorker.controller) {
          const waitingWorker = reg.waiting;
          pendingUpdateWorker = waitingWorker;
          window.dispatchEvent(
            new CustomEvent('insiderview:web-update-ready', {
              detail: {
                applyNow: () => waitingWorker.postMessage({ type: 'SKIP_WAITING' }),
              },
            }),
          );
        }
        reg.addEventListener('updatefound', () => trackInstalling(reg.installing));

        // Check for newly deployed Web builds whenever user switches back to tab
        const checkUpdate = () => {
          if (!document.hidden) {
            void reg.update().catch(() => {});
          }
        };
        document.addEventListener('visibilitychange', checkUpdate);
        window.setInterval(checkUpdate, 15 * 60_000);
      })
      .catch(() => {});
  });
}

const shellFallback = (
  <div className="ti-boot-shell" aria-label={usePhoneShell ? 'Loading TradingIceberg Mobile' : 'Loading TradingIceberg'}>
    <svg width="42" height="42" viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <rect width="64" height="64" rx="14" fill="#071226" stroke="rgba(56,189,248,0.28)" strokeWidth="1.5" />
      <path d="M32 13L48 37H16L32 13Z" fill="#38BDF8" />
      <path d="M18 40H46L37 53H27L18 40Z" fill="#0EA5E9" fillOpacity="0.38" />
    </svg>
    <div className="ti-boot-title">
      TRADING<span>ICEBERG</span>
    </div>
    <div className="ti-boot-bar">
      <div className="ti-boot-bar-fill" />
    </div>
  </div>
);

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <Suspense fallback={shellFallback}>
        {usePhoneShell ? <MobileWebEntry /> : <DesktopEntry />}
      </Suspense>
    </ErrorBoundary>
  </React.StrictMode>,
);
