import React, { useState } from 'react';
import { Check, ChevronDown, ChevronUp, Minus } from 'lucide-react';
import {
  DEFAULT_CLIENT_BILLING_PLANS,
  formatMonthlyEquivalentPrice,
  resolvePlanCodeForTier,
  type BillingPlanSku,
} from '../../services/billingClient';
import {
  TRADINGVIEW_PLAN_COMPARISON_GROUPS,
  type LicenseTier,
  type PlanComparisonCellValue,
} from '../../services/licensePolicy';

export interface PricingComparisonTableProps {
  activeTier: LicenseTier;
  isLight: boolean;
  compact?: boolean;
  defaultExpanded?: boolean;
  currency?: 'INR' | 'USD';
  billingCycle?: 'monthly' | 'yearly';
  plans?: readonly BillingPlanSku[];
}

function renderCellValue(
  value: PlanComparisonCellValue,
  accentColor: string,
  isLight: boolean,
  compact: boolean,
): React.ReactNode {
  if (value === true) {
    return (
      <span
        aria-label="Included"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: compact ? 18 : 20,
          height: compact ? 18 : 20,
          borderRadius: 999,
          background: `${accentColor}22`,
          color: accentColor,
        }}
      >
        <Check size={compact ? 11 : 12} strokeWidth={2.7} />
      </span>
    );
  }
  if (value === false) {
    return (
      <span
        aria-label="Not included"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: isLight ? '#94A3B8' : '#475569',
        }}
      >
        <Minus size={12} strokeWidth={2} />
      </span>
    );
  }
  const isFreeTag = value.toUpperCase() === 'FREE';
  return (
    <span
      style={{
        fontSize: compact ? 10 : 11,
        fontWeight: 700,
        color: isFreeTag ? (isLight ? '#047857' : '#34D399') : isLight ? '#0F172A' : '#E2E8F0',
        padding: isFreeTag ? '1px 6px' : undefined,
        borderRadius: isFreeTag ? 999 : undefined,
        background: isFreeTag ? 'rgba(16, 185, 129, 0.14)' : undefined,
        lineHeight: 1.25,
        display: 'inline-block',
      }}
    >
      {value}
    </span>
  );
}

export const PricingComparisonTable: React.FC<PricingComparisonTableProps> = ({
  activeTier,
  isLight,
  compact = false,
  defaultExpanded = true,
  currency = 'INR',
  billingCycle = 'monthly',
  plans = DEFAULT_CLIENT_BILLING_PLANS,
}) => {
  const [expanded, setExpanded] = useState(defaultExpanded);

  const surfaceBg = isLight ? '#F8FAFC' : '#181F2E';
  const panelBg = isLight ? '#FFFFFF' : '#121722';
  const borderCol = isLight ? 'rgba(15, 23, 42, 0.1)' : 'rgba(255, 255, 255, 0.08)';
  const textPrimary = isLight ? '#0F172A' : '#F1F5F9';
  const textSecondary = isLight ? '#475569' : '#94A3B8';

  const normalizedActive: 'FREE' | 'LITE' | 'PRO' =
    activeTier === 'FREE' ? 'FREE' : activeTier === 'LITE' ? 'LITE' : 'PRO';

  const liteSku = plans.find((p) => p.code === resolvePlanCodeForTier('LITE', billingCycle));
  const proSku = plans.find((p) => p.code === resolvePlanCodeForTier('PRO', billingCycle));
  const freePriceLabel = currency === 'INR' ? '₹0' : '$0';
  const litePriceLabel = liteSku
    ? `${formatMonthlyEquivalentPrice(liteSku, currency).primary}/mo`
    : currency === 'INR'
      ? '₹399/mo'
      : '$5/mo';
  const proPriceLabel = proSku
    ? `${formatMonthlyEquivalentPrice(proSku, currency).primary}/mo`
    : currency === 'INR'
      ? '₹899/mo'
      : '$11/mo';

  return (
    <div
      data-testid={compact ? 'mobile-pricing-comparison' : 'pricing-comparison-table'}
      style={{
        borderRadius: 10,
        border: `1px solid ${borderCol}`,
        background: surfaceBg,
        overflow: 'hidden',
      }}
    >
      <button
        type="button"
        aria-expanded={expanded}
        data-testid={compact ? 'mobile-pricing-comparison-toggle' : 'pricing-comparison-toggle'}
        onClick={() => setExpanded((v) => !v)}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: compact ? '10px 12px' : '10px 14px',
          background: 'transparent',
          border: 'none',
          color: textPrimary,
          fontSize: compact ? 12 : 12.5,
          fontWeight: 700,
          cursor: 'pointer',
          textAlign: 'left',
        }}
      >
        <span>Compare All Plan Features (Free vs Lite vs Pro)</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: textSecondary }}>
          <span>{expanded ? 'Hide matrix' : 'Show full matrix'}</span>
          {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </span>
      </button>

      {expanded && (
        <div
          style={{
            borderTop: `1px solid ${borderCol}`,
            overflowX: 'auto',
            background: panelBg,
          }}
        >
          <table
            style={{
              width: '100%',
              minWidth: compact ? 420 : 580,
              borderCollapse: 'collapse',
              fontSize: compact ? 10.5 : 11.5,
            }}
          >
            <thead>
              <tr
                style={{
                  borderBottom: `1px solid ${borderCol}`,
                  background: surfaceBg,
                }}
              >
                <th
                  style={{
                    textAlign: 'left',
                    padding: compact ? '7px 10px' : '9px 14px',
                    color: textSecondary,
                    fontWeight: 700,
                    fontSize: compact ? 10 : 11,
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                    width: '44%',
                  }}
                >
                  Feature
                </th>
                {(
                  [
                    { id: 'FREE', label: 'Free', price: freePriceLabel, accent: '#94A3B8' },
                    { id: 'LITE', label: 'Lite', price: litePriceLabel, accent: '#3B82F6' },
                    { id: 'PRO', label: 'Pro', price: proPriceLabel, accent: '#A855F7' },
                  ] as const
                ).map((col) => {
                  const isActiveCol = normalizedActive === col.id;
                  return (
                    <th
                      key={col.id}
                      data-testid={`comparison-header-${col.id}`}
                      style={{
                        textAlign: 'center',
                        padding: compact ? '7px 6px' : '9px 10px',
                        width: '18.6%',
                        background: isActiveCol ? `${col.accent}14` : undefined,
                      }}
                    >
                      <div style={{ color: col.accent, fontWeight: 800, fontSize: compact ? 11 : 12 }}>
                        {col.label}
                      </div>
                      <div style={{ color: textSecondary, fontWeight: 600, fontSize: compact ? 9.5 : 10 }}>
                        {col.price}
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {TRADINGVIEW_PLAN_COMPARISON_GROUPS.map((group) => (
                <React.Fragment key={group.id}>
                  <tr>
                    <td
                      colSpan={4}
                      style={{
                        padding: compact ? '6px 10px' : '7px 14px',
                        background: isLight ? 'rgba(15, 23, 42, 0.035)' : 'rgba(255, 255, 255, 0.035)',
                        color: textSecondary,
                        fontWeight: 800,
                        fontSize: compact ? 9.5 : 10.5,
                        textTransform: 'uppercase',
                        letterSpacing: '0.05em',
                        borderTop: `1px solid ${borderCol}`,
                        borderBottom: `1px solid ${borderCol}`,
                      }}
                    >
                      {group.title}
                    </td>
                  </tr>
                  {group.rows.map((row) => (
                    <tr
                      key={row.id}
                      data-testid={`comparison-row-${row.id}`}
                      style={{ borderBottom: `1px solid ${borderCol}` }}
                    >
                      <td style={{ padding: compact ? '6px 10px' : '7px 14px', color: textPrimary }}>
                        <div style={{ fontWeight: 600 }}>{row.label}</div>
                        {row.sublabel && !compact && (
                          <div style={{ fontSize: 10, color: textSecondary, marginTop: 1 }}>
                            {row.sublabel}
                          </div>
                        )}
                      </td>
                      <td
                        style={{
                          textAlign: 'center',
                          padding: compact ? '6px 4px' : '7px 8px',
                          background: normalizedActive === 'FREE' ? 'rgba(148, 163, 184, 0.07)' : undefined,
                        }}
                      >
                        {renderCellValue(row.free, '#10B981', isLight, compact)}
                      </td>
                      <td
                        style={{
                          textAlign: 'center',
                          padding: compact ? '6px 4px' : '7px 8px',
                          background: normalizedActive === 'LITE' ? 'rgba(59, 130, 246, 0.08)' : undefined,
                        }}
                      >
                        {renderCellValue(row.lite, '#3B82F6', isLight, compact)}
                      </td>
                      <td
                        style={{
                          textAlign: 'center',
                          padding: compact ? '6px 4px' : '7px 8px',
                          background: normalizedActive === 'PRO' ? 'rgba(168, 85, 247, 0.09)' : undefined,
                        }}
                      >
                        {renderCellValue(row.pro, '#A855F7', isLight, compact)}
                      </td>
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
