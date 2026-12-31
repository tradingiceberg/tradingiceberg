import React, { Suspense, useEffect, useState } from 'react';
import {
  DEFAULT_CLOUD_SYNC_URL,
  sharedCloudSyncClient,
  type CloudSyncState,
} from '../services/cloudSyncClient';
import { APP_VERSION } from '../utils/appVersion';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import { MobileAuthGate, isMobileJwtExpired } from './MobileAuthGate';
import { MobileErrorBoundary } from './MobileErrorBoundary';
import { initMobileTelemetry } from './mobileTelemetry';

const LazyMobileApp = lazyWithRetry(
  () => import('./MobileApp').then((m) => ({ default: m.MobileApp })),
  { name: 'MobileApp' },
);

const mobileChartFallback = (
  <div
    style={{
      width: '100vw',
      height: '100dvh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: '#040508',
      color: '#94A3B8',
      fontFamily: "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif",
      fontSize: 13,
      fontWeight: 600,
    }}
  >
    Loading TradingIceberg Mobile...
  </div>
);

/**
 * Lightweight auth-first entry for Mobile Web (<768px):
 * Renders `MobileAuthGate` immediately without downloading `chart-engine` (360 KB),
 * `tv-engine` (75 KB), or `MobileApp` (202 KB) until the user has a valid session.
 */
export const MobileWebEntry: React.FC = () => {
  const [cloudState, setCloudState] = useState<CloudSyncState>(() =>
    sharedCloudSyncClient.getState(),
  );
  const [ssoHydrating, setSsoHydrating] = useState<boolean>(() => {
    const cs = sharedCloudSyncClient.getState();
    const hasLocal = Boolean(
      (cs.token && cs.user && !isMobileJwtExpired(cs.token)) ||
        (cs.user && cs.refreshToken),
    );
    return !hasLocal && sharedCloudSyncClient.isFirstPartySsoHost();
  });

  useEffect(() => {
    initMobileTelemetry({
      serverUrl: DEFAULT_CLOUD_SYNC_URL,
      appVersion: APP_VERSION,
    });
    const unsub = sharedCloudSyncClient.subscribe((next) => {
      setCloudState(next);
    });
    let active = true;
    if (sharedCloudSyncClient.isFirstPartySsoHost()) {
      void sharedCloudSyncClient
        .hydrateFromSsoCookie({ timeoutMs: 3_500 })
        .catch(() => ({ status: 'error' as const }))
        .finally(() => {
          if (!active) return;
          setCloudState(sharedCloudSyncClient.getState());
          setSsoHydrating(false);
        });
    } else {
      setSsoHydrating(false);
    }
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const hasValidJwt = Boolean(
    cloudState.token && cloudState.user && !isMobileJwtExpired(cloudState.token),
  );
  const isAuthenticated = Boolean(
    hasValidJwt || (cloudState.user && cloudState.refreshToken),
  );

  if (!isAuthenticated && ssoHydrating) {
    return mobileChartFallback;
  }

  if (!isAuthenticated) {
    return (
      <MobileErrorBoundary>
        <MobileAuthGate
          onAuthenticated={() => {
            setCloudState(sharedCloudSyncClient.getState());
          }}
        />
      </MobileErrorBoundary>
    );
  }

  return (
    <MobileErrorBoundary>
      <Suspense fallback={mobileChartFallback}>
        <LazyMobileApp />
      </Suspense>
    </MobileErrorBoundary>
  );
};

export default MobileWebEntry;
