import React from 'react';
import ReactDOM from 'react-dom/client';
import { DEFAULT_CLOUD_SYNC_URL } from '../services/cloudSyncClient';
import { APP_VERSION } from '../utils/appVersion';
import { MobileApp } from './MobileApp';
import { MobileErrorBoundary } from './MobileErrorBoundary';
import { isNativeCapacitorApp } from './mobileNativeBridge';
import { initMobileTelemetry } from './mobileTelemetry';

initMobileTelemetry({
  serverUrl: DEFAULT_CLOUD_SYNC_URL,
  appVersion: APP_VERSION,
});

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    const payload = (event as Event & { payload?: unknown }).payload;
    const msg = payload instanceof Error ? payload.message : String(payload ?? '');
    if (!/Unable to preload CSS|Failed to fetch dynamically imported module|ChunkLoadError|Loading chunk/i.test(msg)) {
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    try {
      const key = 'insiderview:chunk-reload-ts';
      const last = Number(sessionStorage.getItem(key) || '0');
      if (!last || Date.now() - last > 15_000) {
        sessionStorage.setItem(key, String(Date.now()));
        event.preventDefault();
        window.location.reload();
      }
    } catch {
      // Refuse automatic reload when sessionStorage is blocked to prevent infinite reload loops
    }
  });
}

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  if (isNativeCapacitorApp()) {
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => Promise.all(regs.map((r) => r.unregister())))
      .catch(() => {});
  } else if (import.meta.env.PROD) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {});
    });
  }
}

const rootEl = document.getElementById('mobile-root');
if (rootEl) {
  ReactDOM.createRoot(rootEl).render(
    <React.StrictMode>
      <MobileErrorBoundary>
        <MobileApp />
      </MobileErrorBoundary>
    </React.StrictMode>,
  );
}
