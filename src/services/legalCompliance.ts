/**
 * Commercial Legal & Compliance Pack — Shared Policy Registry & Versioned Acceptance Persistence.
 *
 * Covers Desktop (Electron), Web Terminal, and Mobile (Android Capacitor):
 *  - Risk & SEBI Non-Advisory + Strict BYO-Broker Data Disclaimer
 *  - Terms of Service (Commercial Licensing, Device Seats, Acceptable Use)
 *  - Privacy Policy (DPAPI + AES-256-GCM Vaults, Razorpay/Stripe, GDPR / India DPDP)
 *  - Refund & Cancellation Policy (7-Day Refund Window, Chargeback & Entitlement Adjustment)
 */

import { DEFAULT_CLOUD_SYNC_URL } from './cloudSyncClient';

export const CURRENT_LEGAL_VERSION = '2026-12-v1';
export const LEGAL_EFFECTIVE_DATE = 'December 29, 2026';
export const LEGAL_ACCEPTANCE_STORAGE_KEY = 'iv_legal_acceptance_v1';

export type LegalDocTab = 'disclaimer' | 'terms' | 'privacy' | 'refund';

export interface LegalAcceptanceRecord {
  version: string;
  acceptedAtIso: string;
  userId?: string | null;
}

export interface LegalDocumentSection {
  heading: string;
  paragraphs: readonly string[];
  bullets?: readonly string[];
}

export interface LegalDocumentSpec {
  id: LegalDocTab;
  title: string;
  shortLabel: string;
  calloutTitle?: string;
  calloutTone?: 'warn' | 'info';
  calloutBody?: string;
  sections: readonly LegalDocumentSection[];
  hostedPath: '/terms' | '/privacy' | '/refund';
}

export const LEGAL_DOCUMENTS: Readonly<Record<LegalDocTab, LegalDocumentSpec>> = {
  disclaimer: {
    id: 'disclaimer',
    title: 'Financial Risk, SEBI Non-Advisory & BYO-Data Disclaimer',
    shortLabel: 'Risk & BYO',
    hostedPath: '/terms',
    calloutTone: 'warn',
    calloutTitle: 'Not SEBI-Registered Investment Advice',
    calloutBody:
      'TradingIceberg is independent technical charting, orderflow visualization, and workflow software only. TradingIceberg is NOT a SEBI-registered investment advisor, research analyst, portfolio manager, exchange, or stock broker. Nothing in this application constitutes buy/sell advice, trade calls, or guaranteed profits.',
    sections: [
      {
        heading: '1. Strict Bring-Your-Own-Broker (BYO) Market Data',
        paragraphs: [
          'TradingIceberg operates in strict BYO-Broker mode and does not sell, sublicense, or redistribute third-party exchange feeds. Live market data flows solely through personal brokerage or exchange accounts you explicitly authorize (Indian brokers, MT5 EA Bridge, cTrader Open API, CoinDCX, Delta Exchange, or your personal Binance Read-Only API Key).',
        ],
      },
      {
        heading: '2. Simulation Mode & Paper Trading',
        paragraphs: [
          'When no personal broker is connected, TradingIceberg may launch in Simulation Mode using 100% locally synthesized mathematical data clearly badged as simulated. Paper trading wallets use virtual balances only; fees, slippage, and fills are mathematical estimates and differ from live markets.',
        ],
      },
      {
        heading: '3. High Risk of Derivatives, Forex & Crypto Trading',
        paragraphs: [
          'Trading equities, F&O options, leveraged Forex/CFDs, and cryptocurrency futures carries substantial risk of capital loss. Backtests, Footprint/Heatmap orderflow visuals, and AI market-tape commentary are analytical aids only — you bear 100% responsibility for every real-money order executed through your connected broker.',
        ],
      },
    ],
  },
  terms: {
    id: 'terms',
    title: 'Terms of Service',
    shortLabel: 'Terms',
    hostedPath: '/terms',
    calloutTone: 'info',
    calloutTitle: `Effective ${LEGAL_EFFECTIVE_DATE} · Version ${CURRENT_LEGAL_VERSION}`,
    calloutBody:
      'By using TradingIceberg Desktop, Web, or Android Mobile, you agree to these commercial software license terms, BYO broker obligations, and acceptable use policies.',
    sections: [
      {
        heading: '1. Software License & Device Seat Limits',
        paragraphs: [
          'Free, Lite, Pro, Institutional, and Lifetime plans grant a personal, non-transferable, revocable license to use TradingIceberg across your active plan’s concurrent device seat allowance (with 72-hour offline grace verification).',
        ],
        bullets: [
          'Sharing accounts, reselling license keys, or bypassing concurrent device seat enforcement is strictly prohibited.',
          'Google Play Android builds are limited to simulated Paper Trading and BYO read-only market-data connectivity per store policy.',
        ],
      },
      {
        heading: '2. Broker Credentials & Exchange Compliance',
        paragraphs: [
          'You remain solely responsible for complying with your broker’s and exchange’s API terms, regional eligibility rules, and credential security.',
        ],
        bullets: [
          'For Binance market data, create a Read-Only API Key with Trading and Withdrawals strictly disabled (TradingIceberg never asks for your Binance API Secret).',
          'For live execution brokers, keep withdrawal permissions strictly disabled on API keys and use pre-trade risk caps.',
        ],
      },
      {
        heading: '3. Service Availability & Limitation of Liability',
        paragraphs: [
          'TradingIceberg is provided “AS IS” without guarantees of uninterrupted uptime or zero-latency execution during exchange outages, network drops, or broker API rate limits. To the maximum extent permitted by law, aggregate liability is capped at subscription fees paid in the preceding 3 months.',
        ],
      },
    ],
  },
  privacy: {
    id: 'privacy',
    title: 'Privacy & Vault Security Policy',
    shortLabel: 'Privacy',
    hostedPath: '/privacy',
    calloutTone: 'info',
    calloutTitle: 'Zero Data Selling · Encrypted Broker Vaults',
    calloutBody:
      'We collect only the minimum information required for authentication, cross-device workspace sync, commercial billing, and your optional encrypted BYO broker connections.',
    sections: [
      {
        heading: '1. Credential & Workspace Encryption',
        paragraphs: [
          'All network traffic uses HTTPS/TLS. Optional broker credentials and Read-Only API keys are encrypted at rest using Windows DPAPI (with user-only ACLs) on Desktop and per-user AES-256-GCM HKDF encryption in our Cloud Vault. Raw passwords for brokers like Angel One, Samco, and Motilal Oswal are never persisted.',
        ],
      },
      {
        heading: '2. Payment Processors (Razorpay & Stripe)',
        paragraphs: [
          'Plan upgrades are processed securely by Razorpay (INR: UPI/Cards/NetBanking) or Stripe (USD: Global Cards). TradingIceberg never receives or stores card numbers, CVVs, or UPI PINs — only invoice numbers, plan entitlements, and webhook audit records.',
        ],
      },
      {
        heading: '3. GDPR / India DPDP Data Export & Permanent Deletion',
        paragraphs: [
          'You can export your synced workspace data or permanently erase your account and all cloud-synced drawings, alerts, push tokens, and encrypted broker vaults anytime via Menu -> Account Deletion or our web deletion portal (statutory billing rows are anonymized per GDPR Art. 17).',
        ],
        bullets: [
          'Support: support@tradingiceberg.com',
          'DPDP Grievance Officer: grievance@tradingiceberg.com (7 business day SLA)',
        ],
      },
    ],
  },
  refund: {
    id: 'refund',
    title: 'Refund & Cancellation Policy',
    shortLabel: 'Refunds',
    hostedPath: '/refund',
    calloutTone: 'info',
    calloutTitle: '7-Day Transparent Refund Window',
    calloutBody:
      'Evaluate TradingIceberg free via our Starter tier and Simulation Mode before upgrading. First-time commercial upgrades via Razorpay (INR) or Stripe (USD) are covered by a 7-day refund window.',
    sections: [
      {
        heading: '1. Refund Eligibility',
        paragraphs: [
          'First-time paid upgrades (Lite Monthly/Yearly, Pro Monthly/Yearly, or legacy passes) are eligible for a full refund within 7 calendar days of purchase if TradingIceberg does not meet your workflow needs or if an unresolved technical issue prevents use.',
        ],
        bullets: [
          'Verified duplicate charges or accidental double billing are always refunded 100%.',
          'Requests after 7 calendar days, accounts suspended for Terms abuse/seat sharing, or repeated refund cycling are not eligible.',
        ],
      },
      {
        heading: '2. How to Request a Refund & Payout Timeline',
        paragraphs: [
          'Email billing@tradingiceberg.com from your registered account email with your Invoice Number (INV-YYYYMMDD-XXXXXX from License & Plan -> Orders & Invoices). Approved refunds are reviewed within 2 business days and settled back to your original UPI/card payment method within 5–7 business days via Razorpay or Stripe.',
        ],
      },
      {
        heading: '3. Automatic Entitlement Adjustment & Chargebacks',
        paragraphs: [
          'When a refund or payment dispute/chargeback is processed, the refunded order’s granted plan duration is automatically deducted from your account entitlement (reverting to any prior remaining paid days or the Free tier, and releasing excess device seats).',
        ],
      },
    ],
  },
};

export const LEGAL_TAB_ORDER: readonly LegalDocTab[] = ['disclaimer', 'terms', 'privacy', 'refund'];

export function getHostedLegalUrls(workerBaseUrl?: string | null): {
  terms: string;
  privacy: string;
  refund: string;
  accountDelete: string;
} {
  const base = String(workerBaseUrl || DEFAULT_CLOUD_SYNC_URL).trim().replace(/\/+$/, '');
  return {
    terms: `${base}/terms`,
    privacy: `${base}/privacy`,
    refund: `${base}/refund`,
    accountDelete: `${base}/account-delete`,
  };
}

let legalGateTestOverride: boolean | null = null;

export function setLegalGateTestOverride(enabled: boolean | null): void {
  legalGateTestOverride = enabled;
}

function isVitestRuntime(): boolean {
  return (
    typeof process !== 'undefined' &&
    (process.env.VITEST === 'true' || process.env.NODE_ENV === 'test')
  );
}

function storageKeyFor(userId?: string | null): string {
  const clean = (userId || '').trim();
  return clean ? `${LEGAL_ACCEPTANCE_STORAGE_KEY}:${clean}` : LEGAL_ACCEPTANCE_STORAGE_KEY;
}

export function getLegalAcceptanceRecord(userId?: string | null): LegalAcceptanceRecord | null {
  if (typeof window === 'undefined') return null;
  try {
    const cleanUserId = (userId || '').trim();
    if (cleanUserId) {
      const scopedRaw = window.localStorage.getItem(storageKeyFor(cleanUserId));
      if (scopedRaw) {
        const parsed = JSON.parse(scopedRaw) as Partial<LegalAcceptanceRecord> | null;
        if (parsed && typeof parsed.version === 'string' && typeof parsed.acceptedAtIso === 'string') {
          return {
            version: parsed.version,
            acceptedAtIso: parsed.acceptedAtIso,
            userId: parsed.userId ?? cleanUserId,
          };
        }
      }
      // Only fall back to legacy unscoped storage if it belongs to this same user or had no userId attached
      const legacyRaw = window.localStorage.getItem(LEGAL_ACCEPTANCE_STORAGE_KEY);
      if (legacyRaw) {
        const parsed = JSON.parse(legacyRaw) as Partial<LegalAcceptanceRecord> | null;
        if (
          parsed &&
          typeof parsed.version === 'string' &&
          typeof parsed.acceptedAtIso === 'string' &&
          (parsed.userId == null || parsed.userId === cleanUserId)
        ) {
          return {
            version: parsed.version,
            acceptedAtIso: parsed.acceptedAtIso,
            userId: parsed.userId ?? null,
          };
        }
      }
      return null;
    }

    const raw = window.localStorage.getItem(LEGAL_ACCEPTANCE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LegalAcceptanceRecord> | null;
    if (parsed && typeof parsed.version === 'string' && typeof parsed.acceptedAtIso === 'string') {
      return {
        version: parsed.version,
        acceptedAtIso: parsed.acceptedAtIso,
        userId: parsed.userId ?? null,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function hasAcceptedCurrentLegal(userId?: string | null): boolean {
  const rec = getLegalAcceptanceRecord(userId);
  return Boolean(rec && rec.version === CURRENT_LEGAL_VERSION);
}

export function acceptCurrentLegal(userId?: string | null): LegalAcceptanceRecord {
  const cleanUserId = (userId || '').trim() || null;
  const record: LegalAcceptanceRecord = {
    version: CURRENT_LEGAL_VERSION,
    acceptedAtIso: new Date().toISOString(),
    userId: cleanUserId,
  };
  if (typeof window !== 'undefined') {
    try {
      const serialized = JSON.stringify(record);
      if (cleanUserId) {
        // Strictly scope per user so User A's acceptance never leaks to User B on the same device
        window.localStorage.setItem(storageKeyFor(cleanUserId), serialized);
      } else {
        window.localStorage.setItem(LEGAL_ACCEPTANCE_STORAGE_KEY, serialized);
      }
    } catch {
      // Ignore storage quota exceptions
    }
  }
  return record;
}

export function clearLegalAcceptance(userId?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const cleanUserId = (userId || '').trim();
    if (cleanUserId) {
      window.localStorage.removeItem(storageKeyFor(cleanUserId));
    } else {
      window.localStorage.removeItem(LEGAL_ACCEPTANCE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

/**
 * Opens an external HTTPS legal/portal URL safely across ALL 3 runtimes:
 *  1. Android Capacitor Native -> InsiderviewNative.openExternalBrowser (avoids trapping WebView)
 *  2. Desktop Electron -> window.open (handled by setWindowOpenHandler -> shell.openExternal)
 *  3. Web Browser -> window.open(..., '_blank', 'noopener,noreferrer')
 */
export async function openSafeExternalUrl(rawUrl: string): Promise<boolean> {
  const trimmed = String(rawUrl || '').trim();
  if (!/^https:\/\//i.test(trimmed)) return false;

  if (typeof window !== 'undefined') {
    const cap = (
      window as unknown as {
        Capacitor?: {
          isNativePlatform?: () => boolean;
          Plugins?: {
            InsiderviewNative?: {
              openExternalBrowser?: (opts: { url: string }) => Promise<{ ok?: boolean }>;
            };
          };
        };
      }
    ).Capacitor;
    if (cap?.isNativePlatform?.() && cap.Plugins?.InsiderviewNative?.openExternalBrowser) {
      try {
        const res = await cap.Plugins.InsiderviewNative.openExternalBrowser({ url: trimmed });
        if (res?.ok !== false) return true;
      } catch {
        // Fall through to browser open
      }
    }
    try {
      window.open(trimmed, '_blank', 'noopener,noreferrer');
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function shouldShowFirstLaunchLegalGate(userId?: string | null): boolean {
  if (legalGateTestOverride === false) return false;
  if (legalGateTestOverride !== true && isVitestRuntime()) return false;
  return !hasAcceptedCurrentLegal(userId);
}
