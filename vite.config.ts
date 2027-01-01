import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';

const pkgJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as {
  version?: string;
};
const appVersion = String(pkgJson.version || '0.2.0-beta.4').trim();

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'cloudflare-runtime-builtins-stub',
      resolveId(id) {
        if (id === 'cloudflare:sockets') return '\0cloudflare:sockets';
        return null;
      },
      load(id) {
        if (id === '\0cloudflare:sockets') return 'export const connect = undefined;';
        return null;
      },
    },
    {
      name: 'tradingiceberg-boot-preload',
      transformIndexHtml: {
        order: 'post',
        handler(html, ctx) {
          if (!ctx.bundle) return html;
          // Preload shared core boot chunks in Hop 2 (parallel with vendor-react & CSS) while
          // keeping heavy chart-engine / tv-engine / desktopEntry / web-bridge off static HTML preloads
          // so Mobile Web (<768px) never downloads unused Desktop JS and Electron skips web-bridge.
          const criticalPrefixes = [
            'assets/trading-core-',
            'assets/chart-config-',
            'assets/web-sync-',
            'assets/app-core-',
            'assets/vendor-icons-',
          ];
          const tags: string[] = [];
          // Non-blocking preload of desktop stylesheet so FCP paints inline boot shell immediately
          const desktopCss = Object.values(ctx.bundle).find(
            (item) =>
              item.type === 'asset' &&
              item.fileName.startsWith('assets/desktopEntry-') &&
              item.fileName.endsWith('.css'),
          );
          if (desktopCss && !html.includes(desktopCss.fileName)) {
            tags.push(
              `    <link rel="preload" as="style" media="(min-width: 768px)" crossorigin href="./${desktopCss.fileName}">`,
            );
          }
          for (const prefix of criticalPrefixes) {
            const match = Object.values(ctx.bundle).find(
              (item) => item.type === 'chunk' && item.fileName.startsWith(prefix),
            );
            if (match && !html.includes(match.fileName)) {
              tags.push(`    <link rel="modulepreload" crossorigin href="./${match.fileName}">`);
            }
          }
          if (tags.length === 0) return html;
          return html.replace('</head>', `${tags.join('\n')}\n  </head>`);
        },
      },
    },
  ],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  base: './',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  optimizeDeps: {
    include: ['react', 'react-dom', 'react-dom/client', 'zustand', 'lucide-react'],
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/__cloud_proxy': {
        target: 'https://api.tradingiceberg.com',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/__cloud_proxy/, ''),
      },
      '/__economic_news_proxy': {
        target: 'https://nfs.faireconomy.media',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/__economic_news_proxy/, ''),
      },
      '/__tv_econ_proxy': {
        target: 'https://economic-calendar.tradingview.com',
        changeOrigin: true,
        headers: {
          Origin: 'https://www.tradingview.com',
          Referer: 'https://www.tradingview.com/',
        },
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq) => {
            proxyReq.setHeader('Origin', 'https://www.tradingview.com');
            proxyReq.setHeader('Referer', 'https://www.tradingview.com/');
          });
        },
        rewrite: (p) => p.replace(/^\/__tv_econ_proxy/, ''),
      },
      '/__cftc_proxy': {
        target: 'https://publicreporting.cftc.gov',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/__cftc_proxy/, ''),
      },
    },
    watch: {
      awaitWriteFinish: {
        stabilityThreshold: 200,
        pollInterval: 50,
      },
      ignored: [
        '**/data/**',
        '**/logs/**',
        '**/dist/**',
        '**/dist-mobile/**',
        '**/dist-electron/**',
        '**/release/**',
        '**/android/**',
        '**/cloudflare/worker/node_modules/**',
        '**/coverage/**',
        '**/.wrangler/**',
        '**/tauri_terminal/**',
        '**/*.duckdb*',
        '**/*.sqlite*',
        '**/*.parquet',
        '**/*.db*',
      ],
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: ['es2022', 'chrome109', 'safari16', 'firefox115'],
    minify: 'esbuild',
    cssCodeSplit: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/');
          if (normalized.includes('vite/preload-helper') || normalized.includes('\0vite/preload-helper')) {
            return 'vendor-react';
          }
          if (normalized.includes('/node_modules/')) {
            if (normalized.includes('lucide-react')) {
              return 'vendor-icons';
            }
            if (/\/node_modules\/(react|react-dom|zustand|scheduler)\//.test(normalized)) {
              return 'vendor-react';
            }
            return 'vendor-misc';
          }
          // Strict one-way DAG: trading-core -> chart-config -> tv-engine / chart-engine / web-sync -> app-core -> lazy feeds/brokers -> UI
          if (normalized.includes('/src/tv-engine/')) {
            return 'tv-engine';
          }
          if (
            normalized.includes('/src/services/trading/OptionPricingEngine') ||
            normalized.includes('/src/services/trading/ExchangeSpecEngine') ||
            normalized.includes('/src/services/trading/DualPaperAccounts') ||
            normalized.includes('/src/services/trading/CoinDcxRealMath') ||
            normalized.includes('/src/services/simulationFeedEngine') ||
            normalized.includes('/src/services/live-market-bus') ||
            normalized.includes('/src/services/brokerRequestQueue') ||
            normalized.includes('/src/utils/marketHours') ||
            normalized.includes('/src/utils/marketHolidays') ||
            normalized.includes('/src/utils/timeframe') ||
            normalized.includes('/src/utils/timezones') ||
            normalized.includes('/src/utils/candle-merge') ||
            normalized.includes('/src/utils/live-price') ||
            normalized.includes('/src/utils/geminiPolicy') ||
            normalized.includes('/src/utils/aiSecurityGuard')
          ) {
            return 'trading-core';
          }
          // Lightweight chart config/settings/catalog leaf modules shared by store/services without dragging in canvas chart-engine or tv-engine
          if (
            normalized.includes('/src/chart-engine/chart-settings') ||
            normalized.includes('/src/chart-engine/htf-timeframes') ||
            normalized.includes('/src/chart-engine/footprint-settings') ||
            normalized.includes('/src/chart-engine/indicator-catalog') ||
            normalized.includes('/src/chart-engine/fifty-two-week-hl') ||
            normalized.includes('/src/chart-engine/drawing-tools') ||
            normalized.includes('/src/chart-engine/price-coordinate-contract') ||
            normalized.includes('/src/chart-engine/tick-aggregator')
          ) {
            return 'chart-config';
          }
          if (normalized.includes('/src/chart-engine/local-python-strategy-engine')) {
            return 'python-engine';
          }
          if (normalized.includes('/src/chart-engine/')) {
            return 'chart-engine';
          }
          if (normalized.includes('/src/web/installWebBridge')) {
            return 'web-bridge';
          }
          if (
            normalized.includes('/src/services/cloudSyncClient') ||
            normalized.includes('/src/services/cloudTickArchiveClient') ||
            normalized.includes('/src/services/trading/MobilePaperBrokerEngine') ||
            normalized.includes('/src/utils/alert-audio') ||
            normalized.includes('/src/mobile/mobileTelemetry') ||
            normalized.includes('/src/mobile/webHistoryCache') ||
            normalized.includes('/src/mobile/mobileTimeframeAlign') ||
            normalized.includes('/src/mobile/mobileNativeBridge')
          ) {
            return 'web-sync';
          }
          if (
            normalized.includes('/src/mobile/MobileScreens') ||
            normalized.includes('/src/mobile/MobileSettingsModals') ||
            normalized.includes('/src/mobile/MobileCoinDcxConnectModal') ||
            normalized.includes('/src/mobile/MobileCoinDcxLivePanel') ||
            normalized.includes('/src/mobile/MobileOptionStrikeSheet')
          ) {
            return 'mobile-screens';
          }
          if (
            normalized.includes('/src/services/quant-agent-engine') ||
            normalized.includes('/src/services/quant-prop-montecarlo') ||
            normalized.includes('/src/services/ai-strategy-builder') ||
            normalized.includes('/src/services/cloudTapeAiClient') ||
            normalized.includes('/src/utils/aiVoiceTalk') ||
            normalized.includes('/src/utils/offlineAiKnowledge') ||
            normalized.includes('/src/utils/marketTapeSnapshot') ||
            normalized.includes('/src/utils/aiLiveContext')
          ) {
            return 'ai-engine';
          }
          // Non-boot heavy orderflow/pulse/broker-modal services kept out of app-core so initial boot skips chart-engine & broker modals
          if (
            normalized.includes('/src/services/l2MarketFeedHub') ||
            normalized.includes('/src/services/liquidationFeedClient') ||
            normalized.includes('/src/services/insiderPulseEngine')
          ) {
            return 'chart-feeds';
          }
          if (normalized.includes('/src/services/mt5/mt5EaGenerator')) {
            return 'mt5-ea-gen';
          }
          if (
            normalized.includes('/src/services/userBrokerClient') ||
            normalized.includes('/src/services/billingClient') ||
            normalized.includes('/src/services/coindcxLiveClient') ||
            normalized.includes('/src/services/deltaExchangeClient')
          ) {
            return 'broker-clients';
          }
          if (
            normalized.includes('/src/store/') ||
            normalized.includes('/src/services/') ||
            normalized.includes('/src/mobile/mobileMarketFeed')
          ) {
            return 'app-core';
          }
        },
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
