import React, { useId } from 'react';
import type { UnifiedBrokerId } from '../../services/trading/brokerCatalog';

export interface BrokerBrandIconProps {
  brokerId: UnifiedBrokerId | string;
  size?: number;
  style?: React.CSSProperties;
}

const BrokerBrandIconComponent: React.FC<BrokerBrandIconProps> = ({
  brokerId,
  size = 40,
  style,
}) => {
  const uid = useId().replace(/:/g, '');
  const id = (suffix: string) => `ti-br-${brokerId}-${uid}-${suffix}`;
  const radius = Math.round(size * 0.24);

  const svgProps = {
    width: size,
    height: size,
    viewBox: '0 0 40 40',
    fill: 'none',
    xmlns: 'http://www.w3.org/2000/svg',
    'data-testid': `broker-brand-icon-${brokerId}`,
    'aria-hidden': true as const,
    style: {
      display: 'block',
      flexShrink: 0,
      borderRadius: radius,
      ...style,
    },
  };

  switch (brokerId) {
    case 'fyers':
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={id('bg')} x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#1E40AF" />
              <stop offset="100%" stopColor="#2962FF" />
            </linearGradient>
          </defs>
          <rect width="40" height="40" rx="10" fill={`url(#${id('bg')})`} />
          {/* Slanted double-ribbon FYERS F mark */}
          <path d="M13.5 10.5H29.5L26.8 15.8H16.4L15.1 18.8H24.6L22.1 23.6H12.9L10.3 29.8L13.5 10.5Z" fill="#FFFFFF" />
          <path d="M18.6 18.8H24.6L22.1 23.6H16.2L18.6 18.8Z" fill="#93C5FD" opacity="0.85" />
        </svg>
      );

    case 'dhan':
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={id('bg')} x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#00B386" />
              <stop offset="100%" stopColor="#00D09C" />
            </linearGradient>
          </defs>
          <rect width="40" height="40" rx="10" fill={`url(#${id('bg')})`} />
          {/* Clean white geometric D shield / coin-bolt mark */}
          <path
            d="M12.5 10.5H21.2C26.9 10.5 30.2 14.2 30.2 20C30.2 25.8 26.9 29.5 21.2 29.5H12.5V10.5Z"
            fill="#FFFFFF"
          />
          <path
            d="M17.5 15.1H20.8C23.5 15.1 25.1 17 25.1 20C25.1 23 23.5 24.9 20.8 24.9H17.5V15.1Z"
            fill="#00B386"
          />
          <path d="M18.6 19.6L21.9 16.5L21 19.7H23.1L19.6 23.5L20.5 20.1H18.6Z" fill="#FFFFFF" />
        </svg>
      );

    case 'zerodha':
      return (
        <svg {...svgProps}>
          <rect width="40" height="40" rx="10" fill="#141A24" />
          <rect x="0.75" y="0.75" width="38.5" height="38.5" rx="9.25" stroke="rgba(255,255,255,0.16)" strokeWidth="1.25" />
          {/* Iconic Zerodha Kite origami chevron */}
          <path d="M8.5 23.8L22.2 10.1L31.5 19.4L25.4 25.5L22.2 22.3L16 28.5L8.5 23.8Z" fill="#FF5722" />
          <path d="M16 28.5L22.2 22.3L25.4 25.5L19.2 31.7L16 28.5Z" fill="#D84315" />
          <path d="M22.2 10.1L31.5 19.4L22.2 22.3L22.2 10.1Z" fill="#FF7043" opacity="0.7" />
        </svg>
      );

    case 'upstox':
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={id('bg')} x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#5A298B" />
              <stop offset="100%" stopColor="#7C3AED" />
            </linearGradient>
          </defs>
          <rect width="40" height="40" rx="10" fill={`url(#${id('bg')})`} />
          {/* Upstox geometric U upward-curve emblem */}
          <path
            d="M12.5 11.5H17.3V21.1C17.3 23.2 18.5 24.5 20.5 24.5C22.5 24.5 23.7 23.2 23.7 21.1V15.5H20.8L26.1 9.8L31.4 15.5H28.5V21.4C28.5 26 25.2 29.2 20.5 29.2C15.8 29.2 12.5 26 12.5 21.4V11.5Z"
            fill="#FFFFFF"
          />
        </svg>
      );

    case 'angelone':
      return (
        <svg {...svgProps}>
          <rect width="40" height="40" rx="10" fill="#0F172A" />
          <rect x="0.75" y="0.75" width="38.5" height="38.5" rx="9.25" stroke="rgba(255,255,255,0.16)" strokeWidth="1.25" />
          {/* Angel One tri-tone ascending origami A wing */}
          <path d="M9.5 29.5L19.9 9.5L22.6 15.2L15.1 29.5H9.5Z" fill="#F97316" />
          <path d="M19.9 9.5L30.5 29.5H24.8L17.9 16.3L19.9 9.5Z" fill="#2563EB" />
          <path d="M15.4 25.8L20 19.6L24.5 25.8H15.4Z" fill="#10B981" />
        </svg>
      );

    case 'motilal':
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={id('bg')} x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#F59E0B" />
              <stop offset="100%" stopColor="#FBBF24" />
            </linearGradient>
          </defs>
          <rect width="40" height="40" rx="10" fill={`url(#${id('bg')})`} />
          <rect x="0.75" y="0.75" width="38.5" height="38.5" rx="9.25" stroke="rgba(15,23,42,0.14)" strokeWidth="1.25" />
          {/* Motilal Oswal bold M crown pillar + orbital O */}
          <path
            d="M8.5 28V14.2L14 14.2L18 21.8L22 14.2L27.5 14.2V28H23.1V20.2L19.5 26.8H16.5L12.9 20.2V28H8.5Z"
            fill="#111827"
          />
          <circle cx="30" cy="12" r="3.4" stroke="#111827" strokeWidth="2.1" fill="#FEF3C7" />
        </svg>
      );

    case 'groww':
      return (
        <svg {...svgProps}>
          <defs>
            <clipPath id={id('circle')}>
              <circle cx="20" cy="20" r="16.5" />
            </clipPath>
          </defs>
          <rect width="40" height="40" rx="10" fill="#0F172A" />
          <rect x="0.75" y="0.75" width="38.5" height="38.5" rx="9.25" stroke="rgba(255,255,255,0.14)" strokeWidth="1.25" />
          {/* Official Groww split circle with ascending zig-zag wave */}
          <g clipPath={`url(#${id('circle')})`}>
            <rect x="3" y="3" width="34" height="34" fill="#00D09C" />
            <path d="M3 26.5L12.2 18.6L18.4 23.2L30.8 11.4L37 16.2V37H3V26.5Z" fill="#5367FF" />
            <path
              d="M3 26.5L12.2 18.6L18.4 23.2L30.8 11.4L37 16.2"
              stroke="#FFFFFF"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            />
          </g>
        </svg>
      );

    case 'samco':
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={id('bg')} x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#EA580C" />
              <stop offset="100%" stopColor="#F97316" />
            </linearGradient>
          </defs>
          <rect width="40" height="40" rx="10" fill={`url(#${id('bg')})`} />
          {/* Stylized rising wave S + upward arrow */}
          <path
            d="M11 26.5C13.8 29.2 19.6 29.6 23.2 27C26.4 24.7 26.6 20.6 22.8 18.8L17.4 16.4C14.8 15.2 15.2 12.4 18.1 11.6C20.5 11 23 11.7 25 13.4"
            stroke="#FFFFFF"
            strokeWidth="3.6"
            strokeLinecap="round"
          />
          <path d="M23.5 9.8L29.6 10.2L28.8 16.3" stroke="#BAE6FD" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case 'fivepaisa':
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={id('bg')} x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#DC2626" />
              <stop offset="100%" stopColor="#EF4444" />
            </linearGradient>
          </defs>
          <rect width="40" height="40" rx="10" fill={`url(#${id('bg')})`} />
          {/* Geometric ribbon-5 crest mark */}
          <path
            d="M27.6 10.8H14.5L12.7 20.2L16.3 21.1C17.6 19.9 19.2 19.4 20.9 19.6C23.5 19.9 25 21.5 24.8 23.6C24.5 25.8 22.5 27 19.8 26.9C17.6 26.8 15.6 25.8 14.3 24.3L11.2 27.6C13.4 29.8 16.4 31 20 31C25.5 31 29.3 28 29.7 23.5C30 19.3 26.8 16.1 21.9 15.8C20.3 15.7 18.8 16.1 17.6 16.8L18.1 14.5H27.6V10.8Z"
            fill="#FFFFFF"
          />
        </svg>
      );

    case 'sahi':
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={id('bg')} x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#0891B2" />
              <stop offset="100%" stopColor="#06B6D4" />
            </linearGradient>
          </defs>
          <rect width="40" height="40" rx="10" fill={`url(#${id('bg')})`} />
          {/* Bold crisp white checkmark-bolt */}
          <path
            d="M10.8 20.6L17.4 27.2L29.6 12.6"
            stroke="#FFFFFF"
            strokeWidth="4.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="29.8" cy="26.8" r="2.2" fill="#CCFBF1" />
        </svg>
      );

    case 'coindcx':
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={id('bg')} x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#172554" />
              <stop offset="100%" stopColor="#1E3A8A" />
            </linearGradient>
          </defs>
          <rect width="40" height="40" rx="10" fill={`url(#${id('bg')})`} />
          <rect x="0.75" y="0.75" width="38.5" height="38.5" rx="9.25" stroke="rgba(255,255,255,0.16)" strokeWidth="1.25" />
          {/* Overlapping dual orbital CoinDCX rings */}
          <circle cx="16.4" cy="20" r="8.2" stroke="#3B82F6" strokeWidth="3.2" fill="none" />
          <circle cx="23.6" cy="20" r="8.2" stroke="#38BDF8" strokeWidth="3.2" fill="none" />
          <path
            d="M20 13.7A8.2 8.2 0 0 1 20 26.3A8.2 8.2 0 0 1 20 13.7Z"
            fill="#60A5FA"
            opacity="0.32"
          />
        </svg>
      );

    case 'delta':
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={id('bg')} x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#0D1B2A" />
              <stop offset="100%" stopColor="#0F766E" />
            </linearGradient>
          </defs>
          <rect width="40" height="40" rx="10" fill={`url(#${id('bg')})`} />
          <rect x="0.75" y="0.75" width="38.5" height="38.5" rx="9.25" stroke="rgba(255,255,255,0.16)" strokeWidth="1.25" />
          {/* Sharp faceted geometric Delta triangle */}
          <path d="M20 8.5L31.8 29.5H8.2L20 8.5Z" fill="#14B8A6" />
          <path d="M20 8.5L31.8 29.5H20V8.5Z" fill="#5EEAD4" opacity="0.6" />
          <path d="M20 17.5L25.4 26.8H14.6L20 17.5Z" fill="#0D1B2A" />
        </svg>
      );

    case 'binance':
      return (
        <svg {...svgProps}>
          <rect width="40" height="40" rx="10" fill="#181A20" />
          <rect x="0.75" y="0.75" width="38.5" height="38.5" rx="9.25" stroke="rgba(255,255,255,0.16)" strokeWidth="1.25" />
          {/* Official Binance gold diamond-grid emblem */}
          <g fill="#F3BA2F">
            <path d="M20 8.2L27.2 15.4L24.5 18.1L20 13.6L15.5 18.1L12.8 15.4L20 8.2Z" />
            <path d="M10.9 17.3L13.6 20L10.9 22.7L8.2 20L10.9 17.3Z" />
            <path d="M20 26.4L24.5 21.9L27.2 24.6L20 31.8L12.8 24.6L15.5 21.9L20 26.4Z" />
            <path d="M29.1 17.3L31.8 20L29.1 22.7L26.4 20L29.1 17.3Z" />
            <path d="M20 17.2L22.8 20L20 22.8L17.2 20L20 17.2Z" />
          </g>
        </svg>
      );

    case 'ctrader':
      return (
        <svg {...svgProps}>
          <rect width="40" height="40" rx="10" fill="#0F172A" />
          <rect x="0.75" y="0.75" width="38.5" height="38.5" rx="9.25" stroke="rgba(255,255,255,0.16)" strokeWidth="1.25" />
          {/* cTrader signature emerald & red interlocking orbital c mark */}
          <path
            d="M27.2 13.4A10.2 10.2 0 1 0 27.2 26.6"
            stroke="#10B981"
            strokeWidth="4.2"
            strokeLinecap="round"
            fill="none"
          />
          <rect x="20.2" y="16.4" width="3.8" height="7.6" rx="1" fill="#EF4444" />
          <line x1="22.1" y1="13.2" x2="22.1" y2="27" stroke="#EF4444" strokeWidth="1.6" strokeLinecap="round" />
          <rect x="26.2" y="14.2" width="3.8" height="8.6" rx="1" fill="#10B981" />
          <line x1="28.1" y1="11.2" x2="28.1" y2="25.6" stroke="#10B981" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );

    case 'exness':
      return (
        <svg {...svgProps}>
          <rect width="40" height="40" rx="10" fill="#FFCF01" />
          <rect x="0.75" y="0.75" width="38.5" height="38.5" rx="9.25" stroke="rgba(15,23,42,0.14)" strokeWidth="1.25" />
          {/* Official Exness signature bright yellow tile with bold black angular ex mark */}
          <path
            d="M7.8 20.6C7.8 15.8 11.1 12.6 15.7 12.6C20 12.6 22.8 15.6 22.8 20.3V21.7H12.4C12.7 23.6 14 24.7 16.2 24.7C17.8 24.7 19 24.1 19.9 23.1L22.4 25.5C20.8 27.3 18.6 28.2 15.8 28.2C10.9 28.2 7.8 25.1 7.8 20.6ZM18.3 18.8C18.1 17 17 15.9 15.5 15.9C13.9 15.9 12.8 17 12.5 18.8H18.3Z"
            fill="#111827"
          />
          <path
            d="M23.1 13.1H27.3L29.1 16.7L30.9 13.1H34.9L31.4 20.2L35.2 27.7H31L29 23.7L27 27.7H22.9L26.7 20.2L23.1 13.1Z"
            fill="#111827"
          />
        </svg>
      );

    case 'mt5':
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={id('bg')} x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#1D4ED8" />
              <stop offset="100%" stopColor="#0F172A" />
            </linearGradient>
          </defs>
          <rect width="40" height="40" rx="10" fill={`url(#${id('bg')})`} />
          <rect x="0.75" y="0.75" width="38.5" height="38.5" rx="9.25" stroke="rgba(147,197,253,0.28)" strokeWidth="1.25" />
          {/* MetaTrader 5 signature tri-color trader network ring + crisp 5 badge */}
          <circle cx="20" cy="18.5" r="10.2" stroke="#38BDF8" strokeWidth="2.1" strokeDasharray="16 5" opacity="0.9" />
          <circle cx="20" cy="8.8" r="2.6" fill="#34D399" />
          <circle cx="11.2" cy="23.2" r="2.6" fill="#60A5FA" />
          <circle cx="28.8" cy="23.2" r="2.6" fill="#FBBF24" />
          {/* Center crisp geometric "5" emblem */}
          <path
            d="M24.2 13.2H16.6L15.7 18.6L17.9 19.2C18.6 18.5 19.5 18.2 20.6 18.4C22.1 18.6 23 19.6 22.8 20.9C22.6 22.2 21.5 23 19.9 22.9C18.5 22.8 17.3 22.2 16.5 21.3L14.6 23.3C15.9 24.7 17.8 25.5 20.1 25.5C23.5 25.5 25.8 23.6 26.1 20.8C26.3 18.1 24.4 16.2 21.4 16C20.4 15.9 19.5 16.1 18.7 16.6L19 15.5H24.2V13.2Z"
            fill="#FFFFFF"
          />
          <rect x="13" y="29.5" width="14" height="3.2" rx="1.6" fill="rgba(56,189,248,0.28)" />
          <rect x="15.5" y="30.3" width="9" height="1.6" rx="0.8" fill="#93C5FD" />
        </svg>
      );

    default:
      return (
        <svg {...svgProps}>
          <rect width="40" height="40" rx="10" fill="#1E293B" />
          <path d="M12 25L18 19L22.5 23L29 14" stroke="#38BDF8" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="29" cy="14" r="2.2" fill="#38BDF8" />
        </svg>
      );
  }
};

export const BrokerBrandIcon = React.memo(BrokerBrandIconComponent);
