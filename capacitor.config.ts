import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor Native Android/iOS Wrapper Configuration for Insiderview Mobile Pro.
 *
 * Build & package Android APK:
 *   1. npm run build:mobile
 *   2. npx cap sync android
 *   3. cd android && .\gradlew.bat assembleDebug
 */
const capacitorConfig: CapacitorConfig = {
  appId: 'com.tradingiceberg.mobile',
  appName: 'TradingIceberg',
  webDir: 'dist-mobile',
  server: {
    androidScheme: 'https',
  },
  android: {
    backgroundColor: '#010717',
    resolveServiceWorkerRequests: false,
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    SystemBars: {
      style: 'DARK',
      insetsHandling: 'css',
    },
    StatusBar: {
      overlaysWebView: true,
      backgroundColor: '#010717',
      style: 'DARK',
    },
  },
};

export default capacitorConfig;
