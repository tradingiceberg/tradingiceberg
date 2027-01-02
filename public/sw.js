const CACHE_NAME = 'insiderview-web-shell-v162';
const ASSET_CACHE_NAME = 'insiderview-web-assets-v162';
const CORE_SHELL_URLS = ['./', './index.html', './manifest.webmanifest', './icon.svg', './brand-emblem.png', './icon-192.png'];
const SHELL_PROTECTED_PATHS = ['/', '/index.html', '/manifest.webmanifest', '/icon.svg', '/brand-emblem.png', '/icon-192.png'];
const MAX_ASSET_CACHE_ENTRIES = 120;
const MAX_SHELL_CACHE_ENTRIES = 24;

function isProtectedPath(urlStr, protectedMatchers) {
  try {
    const pathname = new URL(urlStr).pathname;
    return protectedMatchers.some((pat) => (pat === '/' ? pathname === '/' : pathname.includes(pat)));
  } catch {
    return protectedMatchers.some((pat) => pat !== '/' && urlStr.includes(pat));
  }
}

async function trimBoundedCache(cache, maxEntries, protectedMatchers = []) {
  const keys = await cache.keys();
  if (keys.length <= maxEntries) return;
  const removable = keys.filter((req) => !isProtectedPath(req.url || '', protectedMatchers));
  const excess = keys.length - maxEntries;
  await Promise.all(removable.slice(0, excess).map((key) => cache.delete(key)));
}

async function trimAssetCache(cache) {
  await trimBoundedCache(cache, MAX_ASSET_CACHE_ENTRIES, [
    'vendor-react',
    'vendor-icons',
    'trading-core',
    'chart-config',
    'web-sync',
    'app-core',
    'web-bridge',
    'desktopEntry',
    '/icon.svg',
    '/brand-emblem.png',
    '/icon-192.png',
  ]);
}

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(CACHE_NAME);
        await cache.addAll(CORE_SHELL_URLS.map((u) => new Request(u, { cache: 'no-cache' })));
      } catch (err) {
        console.error('[SW] Core shell precache failed:', err);
        throw err;
      }
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME && k !== ASSET_CACHE_NAME)
          .map((k) => caches.delete(k)),
      );
      const assetCache = await caches.open(ASSET_CACHE_NAME);
      await trimAssetCache(assetCache);
      const shellCache = await caches.open(CACHE_NAME);
      await trimBoundedCache(shellCache, MAX_SHELL_CACHE_ENTRIES, SHELL_PROTECTED_PATHS);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Always bypass cache for live/authenticated API, market proxy requests, or cross-origin fetches
  if (
    url.pathname.startsWith('/api/') ||
    url.hostname !== self.location.hostname ||
    req.headers.has('authorization') ||
    req.cache === 'no-store'
  ) {
    return;
  }

  // Immutable content-hashed Vite bundles & static icons: Cache-First with bounded eviction
  if (
    url.pathname.startsWith('/assets/') ||
    url.pathname === '/icon.svg' ||
    url.pathname === '/brand-emblem.png' ||
    url.pathname === '/icon-192.png' ||
    url.pathname === '/icon-512.png'
  ) {
    event.respondWith(
      caches.open(ASSET_CACHE_NAME).then(async (cache) => {
        // Check ASSET_CACHE_NAME first, then fall back to global cache (covers precached icons in CACHE_NAME)
        const hit = (await cache.match(req)) || (await caches.match(req));
        if (hit) return hit;
        try {
          const res = await fetch(req);
          const ct = (res.headers.get('content-type') || '').toLowerCase();
          const isJsOrCss = url.pathname.endsWith('.js') || url.pathname.endsWith('.css');
          if (res.status === 200 && (!isJsOrCss || !ct.includes('text/html'))) {
            const cloned = res.clone();
            event.waitUntil(
              cache
                .put(req, cloned)
                .then(() => trimAssetCache(cache))
                .catch(() => {}),
            );
          }
          return res;
        } catch {
          return new Response('Offline', { status: 503, statusText: 'Service Unavailable' });
        }
      }),
    );
    return;
  }

  // HTML navigations, manifest & shell:
  // ALWAYS Network-First for document navigations so newly deployed Cloudflare Assets builds
  // never boot from a stale index.html referencing deleted content-hashed JS chunks.
  // Cache is used strictly as an offline fallback.
  const isNav = req.mode === 'navigate';
  const shellCacheKey = isNav ? new Request(url.origin + url.pathname, { method: 'GET' }) : req;
  const fetchAndUpdateShell = async () => {
    // Never pass a mode:'navigate' Request into `new Request(req, init)` (throws TypeError in Chromium).
    // Construct a fresh same-origin Request from req.url with cache:'no-cache' instead.
    const networkReq = isNav
      ? new Request(req.url, { cache: 'no-cache', credentials: 'same-origin', redirect: 'follow' })
      : req;
    const res = await fetch(networkReq);
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const cacheable =
      res.status === 200 &&
      (!isNav || (!res.redirected && ct.includes('text/html')));
    if (cacheable) {
      const clone = res.clone();
      event.waitUntil(
        caches
          .open(CACHE_NAME)
          .then((cache) =>
            cache
              .put(shellCacheKey, clone)
              .then(() => trimBoundedCache(cache, MAX_SHELL_CACHE_ENTRIES, SHELL_PROTECTED_PATHS)),
          )
          .catch(() => {}),
      );
    }
    return res;
  };

  event.respondWith(
    fetchAndUpdateShell().catch(async () => {
      const hit = (await caches.match(shellCacheKey)) || (await caches.match(req));
      if (hit) return hit;
      // Only fall back to index.html for document navigations (never serve HTML for missing JS/CSS chunks!)
      if (isNav) {
        const shell = (await caches.match('./index.html')) || (await caches.match('./'));
        if (shell) return shell;
      }
      return new Response('Offline', { status: 503, statusText: 'Service Unavailable' });
    }),
  );
});
