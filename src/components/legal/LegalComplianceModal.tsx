import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FileText,
  Receipt,
  Scale,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  CURRENT_LEGAL_VERSION,
  LEGAL_DOCUMENTS,
  LEGAL_TAB_ORDER,
  acceptCurrentLegal,
  getHostedLegalUrls,
  getLegalAcceptanceRecord,
  openSafeExternalUrl,
  type LegalDocTab,
} from '../../services/legalCompliance';
import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from '../../services/cloudSyncClient';

export interface LegalComplianceModalProps {
  open: boolean;
  mode: 'gate' | 'reader';
  initialTab?: LegalDocTab;
  isLightTheme?: boolean;
  userId?: string | null;
  onAccept?: () => void;
  onClose?: () => void;
}

const TAB_ICONS: Record<LegalDocTab, React.ComponentType<{ size?: number }>> = {
  disclaimer: AlertTriangle,
  terms: FileText,
  privacy: ShieldCheck,
  refund: Receipt,
};

function getFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  const selector = [
    'button:not([disabled])',
    'a[href]',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(', ');
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => !el.hasAttribute('aria-hidden') && el.offsetParent !== null,
  );
}

export const LegalComplianceModal: React.FC<LegalComplianceModalProps> = ({
  open,
  mode,
  initialTab = 'disclaimer',
  isLightTheme = false,
  userId = null,
  onAccept,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<LegalDocTab>(initialTab);
  const [acknowledged, setAcknowledged] = useState(false);
  const dialogCardRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setAcknowledged(false);
  }, [open, initialTab]);

  // Capture-phase keyboard handler: focus trap (Tab/Shift+Tab) + single-layer Escape close in reader mode
  useEffect(() => {
    if (!open) return;
    previousFocusRef.current =
      typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;

    const focusTimer = window.setTimeout(() => {
      const card = dialogCardRef.current;
      const focusables = getFocusableElements(card);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        card?.focus();
      }
    }, 10);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (mode === 'reader') {
          onClose?.();
        }
        return;
      }
      if (e.key === 'Tab') {
        const focusables = getFocusableElements(dialogCardRef.current);
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const activeEl = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!activeEl || activeEl === first || !dialogCardRef.current?.contains(activeEl)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!activeEl || activeEl === last || !dialogCardRef.current?.contains(activeEl)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKeyDown, true);
      try {
        previousFocusRef.current?.focus();
      } catch {
        // Ignore if previous element was unmounted
      }
    };
  }, [open, mode, onClose]);

  if (!open) return null;

  const doc = LEGAL_DOCUMENTS[activeTab];
  const workerBase = sharedCloudSyncClient.getState().serverUrl || DEFAULT_CLOUD_SYNC_URL;
  const hostedUrls = getHostedLegalUrls(workerBase);
  const hostedHref =
    doc.hostedPath === '/privacy'
      ? hostedUrls.privacy
      : doc.hostedPath === '/refund'
        ? hostedUrls.refund
        : hostedUrls.terms;
  const acceptanceRecord = getLegalAcceptanceRecord(userId);

  const bg = isLightTheme ? '#FFFFFF' : '#111622';
  const surface = isLightTheme ? '#F8FAFC' : '#171E2E';
  const border = isLightTheme ? '#E2E8F0' : '#263042';
  const text = isLightTheme ? '#0F172A' : '#F1F5F9';
  const textMuted = isLightTheme ? '#475569' : '#94A3B8';
  const warnBg = isLightTheme ? 'rgba(245, 158, 11, 0.1)' : 'rgba(245, 158, 11, 0.12)';
  const warnText = isLightTheme ? '#92400E' : '#FCD34D';
  const infoBg = isLightTheme ? 'rgba(37, 99, 235, 0.08)' : 'rgba(59, 130, 246, 0.12)';
  const infoText = isLightTheme ? '#1E40AF' : '#93C5FD';

  const handleConfirmAccept = () => {
    if (!acknowledged) return;
    acceptCurrentLegal(userId);
    onAccept?.();
  };

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      setActiveTab(LEGAL_TAB_ORDER[(idx + 1) % LEGAL_TAB_ORDER.length]);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setActiveTab(LEGAL_TAB_ORDER[(idx - 1 + LEGAL_TAB_ORDER.length) % LEGAL_TAB_ORDER.length]);
    }
  };

  const modalNode = (
    <div
      data-testid={mode === 'gate' ? 'legal-first-launch-gate' : 'legal-compliance-modal'}
      role="dialog"
      aria-modal="true"
      aria-labelledby="legal-modal-heading"
      onClick={(e) => {
        if (mode === 'reader' && e.target === e.currentTarget) {
          onClose?.();
        }
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10090,
        backgroundColor: 'rgba(2, 6, 23, 0.74)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        paddingTop: 'max(16px, env(safe-area-inset-top, 16px))',
        paddingBottom: 'max(16px, env(safe-area-inset-bottom, 16px))',
        paddingLeft: 16,
        paddingRight: 16,
      }}
    >
      <div
        ref={dialogCardRef}
        tabIndex={-1}
        style={{
          width: 'min(720px, 96vw)',
          maxHeight: 'min(86dvh, 720px)',
          backgroundColor: bg,
          color: text,
          border: `1px solid ${border}`,
          borderRadius: 14,
          boxShadow: isLightTheme
            ? '0 24px 64px rgba(15, 23, 42, 0.22)'
            : '0 28px 84px rgba(0, 0, 0, 0.78)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          outline: 'none',
          fontFamily: 'var(--font-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif)',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '15px 18px',
            borderBottom: `1px solid ${border}`,
            backgroundColor: surface,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 9,
                background: 'rgba(41, 98, 255, 0.16)',
                color: '#3B82F6',
                display: 'grid',
                placeItems: 'center',
                flexShrink: 0,
              }}
            >
              <Scale size={18} />
            </div>
            <div>
              <h2
                id="legal-modal-heading"
                style={{ margin: 0, fontSize: 15.5, fontWeight: 800, color: text }}
              >
                {mode === 'gate'
                  ? 'Welcome to TradingIceberg — Risk Disclaimer & Legal Terms'
                  : 'TradingIceberg Legal, Risk & Billing Policies'}
              </h2>
              <div style={{ fontSize: 11.5, color: textMuted, marginTop: 2 }}>
                Policy Version {CURRENT_LEGAL_VERSION} · Strict BYO-Broker &amp; Non-Advisory Software
              </div>
            </div>
          </div>

          {mode === 'reader' && (
            <button
              type="button"
              data-testid="legal-modal-close-btn"
              aria-label="Close Legal Modal"
              onClick={() => onClose?.()}
              style={{
                width: 30,
                height: 30,
                borderRadius: 7,
                border: `1px solid ${border}`,
                background: 'transparent',
                color: textMuted,
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={16} />
            </button>
          )}
        </div>

        {/* Tab Bar (WAI-ARIA Tabs with Left/Right arrow support) */}
        <div
          role="tablist"
          aria-label="Legal policy documents"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '10px 16px 0',
            borderBottom: `1px solid ${border}`,
            backgroundColor: surface,
            overflowX: 'auto',
          }}
        >
          {LEGAL_TAB_ORDER.map((tabId, idx) => {
            const spec = LEGAL_DOCUMENTS[tabId];
            const Icon = TAB_ICONS[tabId];
            const active = activeTab === tabId;
            return (
              <button
                key={tabId}
                id={`legal-tab-btn-${tabId}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`legal-tabpanel-${tabId}`}
                data-testid={`legal-tab-${tabId}`}
                onClick={() => setActiveTab(tabId)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '8px 12px',
                  fontSize: 12,
                  fontWeight: active ? 800 : 600,
                  color: active ? '#2962FF' : textMuted,
                  background: 'transparent',
                  border: 'none',
                  borderBottom: active ? '2px solid #2962FF' : '2px solid transparent',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                <Icon size={13} />
                <span>{spec.shortLabel}</span>
              </button>
            );
          })}
        </div>

        {/* Scrollable Document Content */}
        <div
          id={`legal-tabpanel-${activeTab}`}
          role="tabpanel"
          aria-labelledby={`legal-tab-btn-${activeTab}`}
          data-testid={`legal-panel-${activeTab}`}
          style={{
            flex: '1 1 auto',
            overflowY: 'auto',
            padding: '16px 20px',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: text }}>{doc.title}</h3>
            <a
              href={hostedHref}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="legal-hosted-link"
              onClick={(e) => {
                e.preventDefault();
                void openSafeExternalUrl(hostedHref);
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 11.5,
                fontWeight: 700,
                color: '#3B82F6',
                textDecoration: 'none',
              }}
            >
              <span>Web Version</span>
              <ExternalLink size={12} />
            </a>
          </div>

          {doc.calloutBody && (
            <div
              style={{
                padding: '11px 13px',
                borderRadius: 10,
                border:
                  doc.calloutTone === 'warn'
                    ? '1px solid rgba(245, 158, 11, 0.45)'
                    : '1px solid rgba(59, 130, 246, 0.35)',
                backgroundColor: doc.calloutTone === 'warn' ? warnBg : infoBg,
                color: doc.calloutTone === 'warn' ? warnText : infoText,
                fontSize: 12.2,
                lineHeight: 1.55,
              }}
            >
              {doc.calloutTitle && (
                <div style={{ fontWeight: 800, marginBottom: 4 }}>{doc.calloutTitle}</div>
              )}
              <div>{doc.calloutBody}</div>
            </div>
          )}

          {doc.sections.map((section) => (
            <div key={section.heading} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: text }}>{section.heading}</div>
              {section.paragraphs.map((p, idx) => (
                <p
                  key={idx}
                  style={{
                    margin: 0,
                    fontSize: 12.4,
                    lineHeight: 1.6,
                    color: textMuted,
                  }}
                >
                  {p}
                </p>
              ))}
              {section.bullets && section.bullets.length > 0 && (
                <ul
                  style={{
                    margin: '2px 0 0',
                    paddingLeft: 18,
                    fontSize: 12.2,
                    lineHeight: 1.58,
                    color: textMuted,
                  }}
                >
                  {section.bullets.map((b, i) => (
                    <li key={i} style={{ marginBottom: 4 }}>
                      {b}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '14px 18px',
            borderTop: `1px solid ${border}`,
            backgroundColor: surface,
            display: 'flex',
            flexDirection: 'column',
            gap: 11,
          }}
        >
          {mode === 'gate' ? (
            <>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 9,
                  fontSize: 12.2,
                  lineHeight: 1.48,
                  color: text,
                  cursor: 'pointer',
                  userSelect: 'none',
                }}
              >
                <input
                  type="checkbox"
                  data-testid="legal-gate-checkbox"
                  checked={acknowledged}
                  onChange={(e) => setAcknowledged(e.target.checked)}
                  style={{ marginTop: 3, width: 15, height: 15, accentColor: '#2962FF', cursor: 'pointer' }}
                />
                <span>
                  I understand that TradingIceberg is analytical charting software only (<strong>not SEBI-registered investment advice</strong>), operates in <strong>BYO-Broker / Simulation Mode</strong>, and I agree to the <strong>Terms of Service, Privacy Policy &amp; 7-Day Refund Policy</strong>.
                </span>
              </label>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  data-testid="legal-gate-accept-btn"
                  disabled={!acknowledged}
                  onClick={handleConfirmAccept}
                  style={{
                    padding: '10px 18px',
                    borderRadius: 9,
                    border: 'none',
                    backgroundColor: '#2962FF',
                    color: '#FFFFFF',
                    fontSize: 13,
                    fontWeight: 800,
                    cursor: acknowledged ? 'pointer' : 'not-allowed',
                    opacity: acknowledged ? 1 : 0.48,
                  }}
                >
                  Accept &amp; Continue to TradingIceberg
                </button>
              </div>
            </>
          ) : (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: textMuted }}>
                <CheckCircle2 size={14} color={acceptanceRecord?.version === CURRENT_LEGAL_VERSION ? '#10B981' : textMuted} />
                <span>
                  {acceptanceRecord?.version === CURRENT_LEGAL_VERSION
                    ? `Accepted ${acceptanceRecord.version} on ${new Date(acceptanceRecord.acceptedAtIso).toLocaleDateString()}`
                    : `Policy version ${CURRENT_LEGAL_VERSION}`}
                </span>
              </div>
              <button
                type="button"
                data-testid="legal-reader-done-btn"
                onClick={() => onClose?.()}
                style={{
                  padding: '7px 16px',
                  borderRadius: 8,
                  border: 'none',
                  backgroundColor: '#2962FF',
                  color: '#FFFFFF',
                  fontSize: 12.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Done
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalNode, document.body);
  }
  return modalNode;
};
