import React, { useId } from 'react';

export interface SymbolBrandIconProps {
  symbol: string;
  instrumentId?: string | null;
  category?: string | null;
  provider?: string | null;
  size?: number;
  ringColor?: string;
}

const CRYPTO_QUOTES = ['USDT', 'USDC', 'BUSD', 'USD', 'INR', 'EUR', 'GBP', 'JPY', 'BTC', 'ETH'] as const;

const CURRENCY_FLAG_CODES = new Set([
  'USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'NZD',
  'INR', 'HKD', 'SGD', 'CNH', 'CNY', 'ZAR', 'MXN', 'TRY',
  'SEK', 'NOK', 'KRW', 'BRL',
]);

function normalizeRawSymbol(raw: string): string {
  const up = String(raw || '').trim().toUpperCase();
  // Strip common Exness / exchange / option suffixes cleanly
  const base = up.split(/\s+/)[0] || up;
  return base.replace(/^(?:B-|NSE:|BSE:|MCX:)/, '').replace(/(?:-EQ|-INDEX|_USDT|_USD)$/i, '');
}

function extractCryptoBase(raw: string): string | null {
  const clean = normalizeRawSymbol(raw).replace(/[^A-Z0-9]/g, '');
  if (!clean) return null;
  if (CRYPTO_MARK_REGISTRY[clean]) return clean;
  for (const q of CRYPTO_QUOTES) {
    if (clean.endsWith(q) && clean.length > q.length) {
      const candidate = clean.slice(0, clean.length - q.length);
      if (CRYPTO_MARK_REGISTRY[candidate]) return candidate;
    }
  }
  return null;
}

function extractForexPair(raw: string): [string, string] | null {
  const clean = normalizeRawSymbol(raw).replace(/[^A-Z]/g, '');
  if (clean.length === 6) {
    const base = clean.slice(0, 3);
    const quote = clean.slice(3, 6);
    if (CURRENCY_FLAG_CODES.has(base) && CURRENCY_FLAG_CODES.has(quote)) {
      return [base, quote];
    }
  }
  return null;
}

interface CryptoSpec {
  bg: string;
  border?: string;
  render: (uid: string) => React.ReactNode;
}

const CRYPTO_MARK_REGISTRY: Record<string, CryptoSpec> = {
  BTC: {
    bg: '#F7931A',
    render: () => (
      <svg width="60%" height="60%" viewBox="0 0 24 24" fill="#FFFFFF" aria-hidden="true">
        <path d="M16.5 10.6c.4-2.1-1.3-3.2-3.5-3.9l.7-2.8-1.7-.4-.7 2.7c-.4-.1-.9-.2-1.4-.3l.7-2.8-1.7-.4-.7 2.8c-.4-.1-.7-.2-1.1-.3l-2.3-.6-.4 1.8s1.3.3 1.2.3c.7.2.8.6.8 1l-.8 3.3h-.2l-1.2 4.6c-.1.2-.3.5-.8.4l-1.2-.3-.8 1.9 2.2.5c.4.1.8.2 1.2.3l-.7 2.9 1.7.4.7-2.8c.5.1.9.2 1.4.3l-.7 2.8 1.7.4.7-2.9c2.9.6 5.1.3 6-2.3.7-2.1 0-3.3-1.6-4.1 1.1-.2 2-.9 2.2-2.4zm-3.9 5.5c-.5 2.1-4 .9-5.1.7l.9-3.6c1.1.3 4.8.8 4.2 2.9zm.5-5.5c-.5 1.9-3.3.9-4.3.7l.8-3.3c1 .2 4 .7 3.5 2.6z" />
      </svg>
    ),
  },
  ETH: {
    bg: '#627EEA',
    render: () => (
      <svg width="56%" height="56%" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <polygon points="12,2.2 6.2,12.1 12,15.6 17.8,12.1" fill="#FFFFFF" opacity="0.92" />
        <polygon points="12,2.2 12,15.6 17.8,12.1" fill="#CBD5E1" opacity="0.72" />
        <polygon points="12,17.1 6.2,13.5 12,21.8 17.8,13.5" fill="#FFFFFF" />
      </svg>
    ),
  },
  SOL: {
    bg: '#0D1017',
    border: '1px solid rgba(255,255,255,0.1)',
    render: (uid) => (
      <svg width="58%" height="58%" viewBox="0 0 24 24" aria-hidden="true">
        <defs>
          <linearGradient id={`sol-${uid}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#00FFA3" />
            <stop offset="100%" stopColor="#DC1FFF" />
          </linearGradient>
        </defs>
        <path
          d="M5.5 7.5L7.3 5.5h11.2l-1.8 2H5.5zm0 9l1.8-2h11.2l-1.8 2H5.5zm13-4.5L16.7 10H5.5l1.8 2h11.2z"
          fill={`url(#sol-${uid})`}
        />
      </svg>
    ),
  },
  XRP: {
    bg: '#23292F',
    border: '1px solid rgba(255,255,255,0.09)',
    render: () => (
      <svg width="54%" height="54%" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
        <path d="M5.5 6l4.9 4.7a2.2 2.2 0 0 0 3.2 0L18.5 6" />
        <path d="M5.5 18l4.9-4.7a2.2 2.2 0 0 1 3.2 0L18.5 18" />
      </svg>
    ),
  },
  BNB: {
    bg: '#14120C',
    border: '1px solid rgba(243,186,47,0.32)',
    render: () => (
      <svg width="60%" height="60%" viewBox="0 0 24 24" fill="#F3BA2F" aria-hidden="true">
        <path d="M12 4.3l2.8 2.8-4.9 4.9-2.8-2.8L12 4.3zm0 15.4l-2.8-2.8 4.9-4.9 2.8 2.8L12 19.7zM5.2 12l2.2-2.2L9.6 12l-2.2 2.2L5.2 12zm13.6 0l-2.2 2.2-2.2-2.2 2.2-2.2L18.8 12zM12 9.6L14.4 12 12 14.4 9.6 12 12 9.6z" />
      </svg>
    ),
  },
  DOGE: {
    bg: 'radial-gradient(circle at 35% 30%, #F2D675, #C2A633 70%, #9A7E1C)',
    render: () => (
      <svg width="58%" height="58%" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M8 6h4.8c3.6 0 6.2 2.4 6.2 6s-2.6 6-6.2 6H8V6zm2.6 2.3v7.4h2.1c2.2 0 3.6-1.4 3.6-3.7s-1.4-3.7-3.6-3.7h-2.1z" fill="#FFFBEB" />
        <rect x="6" y="11" width="7.2" height="2" rx="1" fill="#FFFBEB" />
      </svg>
    ),
  },
  ADA: {
    bg: '#0033AD',
    render: () => (
      <svg width="62%" height="62%" viewBox="0 0 24 24" fill="#FFFFFF" aria-hidden="true">
        <circle cx="12" cy="12" r="2.2" />
        <circle cx="12" cy="6.2" r="1.4" />
        <circle cx="12" cy="17.8" r="1.4" />
        <circle cx="7" cy="9.1" r="1.4" />
        <circle cx="17" cy="9.1" r="1.4" />
        <circle cx="7" cy="14.9" r="1.4" />
        <circle cx="17" cy="14.9" r="1.4" />
      </svg>
    ),
  },
  AVAX: {
    bg: '#E84142',
    render: () => (
      <svg width="58%" height="58%" viewBox="0 0 24 24" fill="#FFFFFF" aria-hidden="true">
        <path d="M12.2 5.2L5.4 17.5h3.5l3.3-6.1 3.3 6.1h3.5L12.2 5.2zm4.8 8.3l-1.9 4h3.8l-1.9-4z" />
      </svg>
    ),
  },
  DOT: {
    bg: '#E6007A',
    render: () => (
      <svg width="58%" height="58%" viewBox="0 0 24 24" fill="#FFFFFF" aria-hidden="true">
        <ellipse cx="12" cy="6.2" rx="2.7" ry="1.8" />
        <ellipse cx="12" cy="17.8" rx="2.7" ry="1.8" />
        <ellipse cx="6.8" cy="9.2" rx="1.8" ry="2.6" transform="rotate(-30 6.8 9.2)" />
        <ellipse cx="17.2" cy="14.8" rx="1.8" ry="2.6" transform="rotate(-30 17.2 14.8)" />
        <ellipse cx="17.2" cy="9.2" rx="1.8" ry="2.6" transform="rotate(30 17.2 9.2)" />
        <ellipse cx="6.8" cy="14.8" rx="1.8" ry="2.6" transform="rotate(30 6.8 14.8)" />
      </svg>
    ),
  },
  LINK: {
    bg: '#2A5ADA',
    render: () => (
      <svg width="56%" height="56%" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="2.8" strokeLinejoin="round" aria-hidden="true">
        <polygon points="12,3.5 19.2,7.8 19.2,16.2 12,20.5 4.8,16.2 4.8,7.8" />
      </svg>
    ),
  },
  LTC: {
    bg: '#345D9D',
    render: () => (
      <svg width="58%" height="58%" viewBox="0 0 24 24" fill="#FFFFFF" aria-hidden="true">
        <path d="M9.6 5.5h3.1l-1.5 6 2.5-.9-.6 2.1-2.5.9-.7 2.8h6.4l-.7 2.4H6.7l1.3-5-1.9.7.6-2.1 1.9-.7 1-6.2z" />
      </svg>
    ),
  },
  TRX: {
    bg: '#EF0027',
    render: () => (
      <svg width="58%" height="58%" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="1.9" strokeLinejoin="round" aria-hidden="true">
        <polygon points="4.5,5.5 19.5,8.5 11.2,19.5" />
        <path d="M4.5 5.5l8.3 5.2 6.7-2.2M12.8 10.7l-1.6 8.8" />
      </svg>
    ),
  },
  MATIC: {
    bg: '#8247E5',
    render: () => (
      <svg width="58%" height="58%" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="2.1" strokeLinejoin="round" aria-hidden="true">
        <path d="M8.5 15.2l-3.5-2V9.3l3.5-2 3.5 2v5.4l3.5 2 3.5-2v-3.9l-3.5-2-2.2 1.2" />
      </svg>
    ),
  },
  POL: {
    bg: '#8247E5',
    render: () => (
      <svg width="58%" height="58%" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="2.1" strokeLinejoin="round" aria-hidden="true">
        <path d="M8.5 15.2l-3.5-2V9.3l3.5-2 3.5 2v5.4l3.5 2 3.5-2v-3.9l-3.5-2-2.2 1.2" />
      </svg>
    ),
  },
  TON: {
    bg: '#0098EA',
    render: () => (
      <svg width="56%" height="56%" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
        <path d="M6.2 7.2h11.6a1.4 1.4 0 0 1 1.2 2.1L12 19.6 5 9.3a1.4 1.4 0 0 1 1.2-2.1z" />
        <line x1="12" y1="7.2" x2="12" y2="19.6" />
      </svg>
    ),
  },
  SUI: {
    bg: '#4DA2FF',
    render: () => (
      <svg width="56%" height="56%" viewBox="0 0 24 24" fill="#FFFFFF" aria-hidden="true">
        <path d="M12 3.5c0 0-5.8 6.5-5.8 10.7a5.8 5.8 0 0 0 11.6 0C17.8 10 12 3.5 12 3.5zm0 13.8a3.1 3.1 0 0 1-3.1-3.1c0-1.6 1.5-3.8 3.1-5.8 1.6 2 3.1 4.2 3.1 5.8a3.1 3.1 0 0 1-3.1 3.1z" />
      </svg>
    ),
  },
  UNI: {
    bg: '#FF007A',
    render: () => (
      <span style={{ fontSize: '42%', fontWeight: 900, color: '#FFFFFF', letterSpacing: '-0.02em' }}>UNI</span>
    ),
  },
  BCH: {
    bg: '#0AC18E',
    render: () => (
      <span style={{ fontSize: '50%', fontWeight: 900, color: '#FFFFFF' }}>₿</span>
    ),
  },
  XLM: {
    bg: '#14171F',
    border: '1px solid rgba(255,255,255,0.14)',
    render: () => (
      <svg width="58%" height="58%" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4.6" />
        <line x1="4.5" y1="15.5" x2="19.5" y2="8.5" />
        <line x1="4.5" y1="18.2" x2="19.5" y2="11.2" />
      </svg>
    ),
  },
  AAVE: {
    bg: 'linear-gradient(135deg, #B6509E, #2EBAC6)',
    render: () => (
      <span style={{ fontSize: '52%', fontWeight: 900, color: '#FFFFFF' }}>A</span>
    ),
  },
  SHIB: {
    bg: '#FFA409',
    render: () => (
      <span style={{ fontSize: '36%', fontWeight: 900, color: '#1F1300' }}>SHIB</span>
    ),
  },
  PEPE: {
    bg: '#3D9943',
    render: () => (
      <span style={{ fontSize: '36%', fontWeight: 900, color: '#FFFFFF' }}>PEPE</span>
    ),
  },
  NEAR: {
    bg: '#111418',
    border: '1px solid rgba(0,236,151,0.35)',
    render: () => (
      <span style={{ fontSize: '46%', fontWeight: 900, color: '#00EC97' }}>N</span>
    ),
  },
  ATOM: {
    bg: '#2E3148',
    render: () => (
      <svg width="58%" height="58%" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="1.5" aria-hidden="true">
        <circle cx="12" cy="12" r="2" fill="#FFFFFF" />
        <ellipse cx="12" cy="12" rx="8" ry="3.2" transform="rotate(30 12 12)" />
        <ellipse cx="12" cy="12" rx="8" ry="3.2" transform="rotate(-30 12 12)" />
        <ellipse cx="12" cy="12" rx="8" ry="3.2" transform="rotate(90 12 12)" />
      </svg>
    ),
  },
};

function renderFlagSvg(code: string, px: number, clipId: string): React.ReactNode {
  switch (code) {
    case 'USD':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" aria-hidden="true">
          <defs><clipPath id={clipId}><circle cx="12" cy="12" r="12" /></clipPath></defs>
          <g clipPath={`url(#${clipId})`}>
            <rect width="24" height="24" fill="#FFFFFF" />
            <rect y="0" width="24" height="2.4" fill="#B22234" />
            <rect y="4.8" width="24" height="2.4" fill="#B22234" />
            <rect y="9.6" width="24" height="2.4" fill="#B22234" />
            <rect y="14.4" width="24" height="2.4" fill="#B22234" />
            <rect y="19.2" width="24" height="2.4" fill="#B22234" />
            <rect width="12.5" height="12" fill="#3C3B6E" />
            <circle cx="3" cy="3" r="0.9" fill="#FFF" />
            <circle cx="6.2" cy="3" r="0.9" fill="#FFF" />
            <circle cx="9.4" cy="3" r="0.9" fill="#FFF" />
            <circle cx="4.6" cy="6" r="0.9" fill="#FFF" />
            <circle cx="7.8" cy="6" r="0.9" fill="#FFF" />
            <circle cx="3" cy="9" r="0.9" fill="#FFF" />
            <circle cx="6.2" cy="9" r="0.9" fill="#FFF" />
            <circle cx="9.4" cy="9" r="0.9" fill="#FFF" />
          </g>
        </svg>
      );
    case 'EUR':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="12" fill="#003399" />
          <g fill="#FFCC00">
            <circle cx="12" cy="4.4" r="1.15" />
            <circle cx="12" cy="19.6" r="1.15" />
            <circle cx="4.4" cy="12" r="1.15" />
            <circle cx="19.6" cy="12" r="1.15" />
            <circle cx="6.6" cy="6.6" r="1.15" />
            <circle cx="17.4" cy="6.6" r="1.15" />
            <circle cx="6.6" cy="17.4" r="1.15" />
            <circle cx="17.4" cy="17.4" r="1.15" />
          </g>
        </svg>
      );
    case 'GBP':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" aria-hidden="true">
          <defs><clipPath id={clipId}><circle cx="12" cy="12" r="12" /></clipPath></defs>
          <g clipPath={`url(#${clipId})`}>
            <rect width="24" height="24" fill="#012169" />
            <path d="M0 0L24 24M24 0L0 24" stroke="#FFF" strokeWidth="4.6" />
            <path d="M0 0L24 24M24 0L0 24" stroke="#C8102E" strokeWidth="2.2" />
            <path d="M12 0V24M0 12H24" stroke="#FFF" strokeWidth="6" />
            <path d="M12 0V24M0 12H24" stroke="#C8102E" strokeWidth="3.2" />
          </g>
        </svg>
      );
    case 'JPY':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="12" fill="#FFFFFF" />
          <circle cx="12" cy="12" r="5.6" fill="#BC002D" />
        </svg>
      );
    case 'CHF':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="12" fill="#D52B1E" />
          <rect x="9.6" y="5.5" width="4.8" height="13" rx="0.8" fill="#FFFFFF" />
          <rect x="5.5" y="9.6" width="13" height="4.8" rx="0.8" fill="#FFFFFF" />
        </svg>
      );
    case 'CAD':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" aria-hidden="true">
          <defs><clipPath id={clipId}><circle cx="12" cy="12" r="12" /></clipPath></defs>
          <g clipPath={`url(#${clipId})`}>
            <rect width="6.5" height="24" fill="#D80621" />
            <rect x="6.5" width="11" height="24" fill="#FFFFFF" />
            <rect x="17.5" width="6.5" height="24" fill="#D80621" />
            <path d="M12 6.8l1.2 2.9 2.3-.8-.9 2.5 1.8 1.2-2.7.9.4 1.6-2.1-.6-2.1.6.4-1.6-2.7-.9 1.8-1.2-.9-2.5 2.3.8L12 6.8z" fill="#D80621" />
          </g>
        </svg>
      );
    case 'AUD':
    case 'NZD':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" aria-hidden="true">
          <defs><clipPath id={clipId}><circle cx="12" cy="12" r="12" /></clipPath></defs>
          <g clipPath={`url(#${clipId})`}>
            <rect width="24" height="24" fill="#00008B" />
            <rect width="12" height="11" fill="#012169" />
            <path d="M6 0V11M0 5.5H12" stroke="#FFF" strokeWidth="2.8" />
            <path d="M6 0V11M0 5.5H12" stroke="#C8102E" strokeWidth="1.4" />
            <circle cx="17.5" cy="7.5" r="1.4" fill={code === 'NZD' ? '#EF4444' : '#FFFFFF'} />
            <circle cx="19" cy="13.5" r="1.3" fill={code === 'NZD' ? '#EF4444' : '#FFFFFF'} />
            <circle cx="15.5" cy="17.5" r="1.5" fill={code === 'NZD' ? '#EF4444' : '#FFFFFF'} />
            <circle cx="7" cy="17" r="1.9" fill="#FFFFFF" />
          </g>
        </svg>
      );
    case 'INR':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" aria-hidden="true">
          <defs><clipPath id={clipId}><circle cx="12" cy="12" r="12" /></clipPath></defs>
          <g clipPath={`url(#${clipId})`}>
            <rect width="24" height="8" fill="#FF9933" />
            <rect y="8" width="24" height="8" fill="#FFFFFF" />
            <rect y="16" width="24" height="8" fill="#138808" />
            <circle cx="12" cy="12" r="2.6" fill="none" stroke="#000080" strokeWidth="1.2" />
          </g>
        </svg>
      );
    case 'CNH':
    case 'CNY':
    case 'HKD':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="12" fill="#DE2910" />
          <circle cx="9.2" cy="9.5" r="2.6" fill="#FFDE00" />
        </svg>
      );
    case 'SGD':
    case 'TRY':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="12" fill="#E30A17" />
          <circle cx="11" cy="12" r="4.5" fill="#FFFFFF" />
          <circle cx="12.6" cy="12" r="3.6" fill="#E30A17" />
        </svg>
      );
    case 'ZAR':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" aria-hidden="true">
          <defs><clipPath id={clipId}><circle cx="12" cy="12" r="12" /></clipPath></defs>
          <g clipPath={`url(#${clipId})`}>
            <rect width="24" height="12" fill="#E03C31" />
            <rect y="12" width="24" height="12" fill="#001489" />
            <path d="M0 4L10 12L0 20" stroke="#007749" strokeWidth="5.5" fill="none" />
            <line x1="10" y1="12" x2="24" y2="12" stroke="#007749" strokeWidth="4.5" />
          </g>
        </svg>
      );
    case 'MXN':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" aria-hidden="true">
          <defs><clipPath id={clipId}><circle cx="12" cy="12" r="12" /></clipPath></defs>
          <g clipPath={`url(#${clipId})`}>
            <rect width="8" height="24" fill="#006847" />
            <rect x="8" width="8" height="24" fill="#FFFFFF" />
            <rect x="16" width="8" height="24" fill="#CE1126" />
          </g>
        </svg>
      );
    case 'SEK':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" aria-hidden="true">
          <defs><clipPath id={clipId}><circle cx="12" cy="12" r="12" /></clipPath></defs>
          <g clipPath={`url(#${clipId})`}>
            <rect width="24" height="24" fill="#006AA7" />
            <rect x="7" width="4" height="24" fill="#FECC00" />
            <rect y="10" width="24" height="4" fill="#FECC00" />
          </g>
        </svg>
      );
    default:
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="12" fill="#1E293B" />
          <text x="12" y="15.5" textAnchor="middle" fill="#E2E8F0" fontSize="9.5" fontWeight="800" fontFamily="system-ui, sans-serif">
            {code.slice(0, 2)}
          </text>
        </svg>
      );
  }
}

const FALLBACK_BG_PALETTE = [
  '#2563EB', '#0891B2', '#059669', '#7C3AED', '#DB2777', '#D97706', '#4F46E5', '#0D9488',
];

function hashTickerColor(sym: string): string {
  let h = 0;
  for (let i = 0; i < sym.length; i += 1) {
    h = (h * 31 + sym.charCodeAt(i)) | 0;
  }
  return FALLBACK_BG_PALETTE[Math.abs(h) % FALLBACK_BG_PALETTE.length];
}

export const SymbolBrandIcon: React.FC<SymbolBrandIconProps> = React.memo(({
  symbol,
  instrumentId,
  category,
  provider,
  size = 36,
  ringColor = '#0B0C0F',
}) => {
  const uid = useId().replace(/:/g, '');
  const clean = normalizeRawSymbol(symbol || instrumentId || '');
  const compact = clean.replace(/[^A-Z0-9]/g, '');
  const isIndian =
    category === 'INDIAN' ||
    provider === 'FYERS' ||
    provider === 'NSE' ||
    String(instrumentId || '').toUpperCase().startsWith('FYERS:') ||
    String(instrumentId || '').toUpperCase().startsWith('NSE:');

  const wrapStyle = (bg: string, border = 'none'): React.CSSProperties => ({
    width: size,
    height: size,
    borderRadius: 999,
    background: bg,
    border,
    display: 'inline-grid',
    placeItems: 'center',
    flexShrink: 0,
    overflow: 'hidden',
    position: 'relative',
    fontSize: size,
    lineHeight: 1,
  });

  // 1. Metals (Gold / Silver / Platinum / Palladium) with quote currency flag
  if (compact.startsWith('XAU') || compact.startsWith('XAG') || compact.startsWith('XPT') || compact.startsWith('XPD')) {
    const isGold = compact.startsWith('XAU');
    const isSilver = compact.startsWith('XAG');
    const quoteCode = compact.slice(3, 6);
    const hasQuoteFlag = CURRENCY_FLAG_CODES.has(quoteCode);
    const subSize = Math.round(size * 0.62);
    const metalGrad = isGold
      ? 'linear-gradient(145deg, #FDE047, #CA8A04)'
      : isSilver
        ? 'linear-gradient(145deg, #E2E8F0, #64748B)'
        : 'linear-gradient(145deg, #CBD5E1, #475569)';

    if (hasQuoteFlag) {
      return (
        <span style={{ width: size, height: size, position: 'relative', display: 'inline-block', flexShrink: 0 }}>
          <span
            style={{
              position: 'absolute',
              left: 0,
              top: 1,
              width: subSize,
              height: subSize,
              borderRadius: 999,
              background: metalGrad,
              border: `1.5px solid ${ringColor}`,
              display: 'grid',
              placeItems: 'center',
              zIndex: 2,
            }}
          >
            <svg width="62%" height="62%" viewBox="0 0 24 24" fill={isGold ? '#422006' : '#0F172A'} aria-hidden="true">
              <path d="M4.5 17.5L7.2 8.5h9.6l2.7 9H4.5zm4.6-7l-1.3 5h8.4l-1.3-5H9.1z" />
            </svg>
          </span>
          <span
            style={{
              position: 'absolute',
              right: 0,
              bottom: 1,
              width: subSize,
              height: subSize,
              borderRadius: 999,
              overflow: 'hidden',
              border: `1.5px solid ${ringColor}`,
              display: 'grid',
              placeItems: 'center',
              zIndex: 1,
            }}
          >
            {renderFlagSvg(quoteCode, subSize - 2, `mq-${uid}`)}
          </span>
        </span>
      );
    }
    return (
      <span style={wrapStyle(metalGrad)}>
        <svg width="58%" height="58%" viewBox="0 0 24 24" fill={isGold ? '#422006' : '#0F172A'} aria-hidden="true">
          <path d="M4.5 17.5L7.2 8.5h9.6l2.7 9H4.5zm4.6-7l-1.3 5h8.4l-1.3-5H9.1z" />
        </svg>
      </span>
    );
  }

  // 2. Energy Commodities (USOIL / UKOIL / XNGUSD)
  if (compact === 'USOIL' || compact === 'UKOIL' || compact === 'WTI' || compact === 'BRENT' || compact === 'CRUDEOIL') {
    return (
      <span style={wrapStyle('linear-gradient(145deg, #1E293B, #090D16)', '1px solid rgba(56,189,248,0.3)')}>
        <svg width="56%" height="56%" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3.2C12 3.2 6 10.1 6 14.5a6 6 0 0 0 12 0C18 10.1 12 3.2 12 3.2z" fill="#0EA5E9" />
          <path d="M9.5 14.6a2.8 2.8 0 0 0 2.8 2.8" stroke="#E0F2FE" strokeWidth="1.7" strokeLinecap="round" fill="none" />
        </svg>
      </span>
    );
  }
  if (compact === 'XNGUSD' || compact === 'NATGAS') {
    return (
      <span style={wrapStyle('linear-gradient(145deg, #0C4A6E, #082F49)', '1px solid rgba(56,189,248,0.35)')}>
        <svg width="56%" height="56%" viewBox="0 0 24 24" fill="#38BDF8" aria-hidden="true">
          <path d="M12.3 3c.3 3.4-2.5 5-2.5 8.1 0 1.4.9 2.4 2.2 2.4 1.5 0 2.4-1.3 2.3-3.1 2.2 1.6 3.5 3.9 3.5 6.3A5.8 5.8 0 0 1 6.2 16.7c0-4.6 3.4-7.5 6.1-13.7z" />
        </svg>
      </span>
    );
  }

  // 3. Global Indices (USTEC/NAS100, US30, US500/SPX500, DE40/GER40, UK100, JP225, DXY)
  if (compact === 'USTEC' || compact === 'NAS100' || compact === 'NDX') {
    return (
      <span style={wrapStyle('#0090DA')}>
        <svg width="66%" height="66%" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3.8 17L8 7h3.2L7 17H3.8zm6.4 0L14.4 7h3.2l-4.2 10h-3.2z" fill="#FFFFFF" />
          <circle cx="19.1" cy="15.4" r="2.1" fill="#BAE6FD" />
        </svg>
      </span>
    );
  }
  if (compact === 'US30' || compact === 'DJ30' || compact === 'US500' || compact === 'SPX500' || compact === 'SPX') {
    const label = compact.includes('30') ? '30' : '500';
    return (
      <span style={wrapStyle('linear-gradient(145deg, #1E3A8A, #991B1B)', '1px solid rgba(255,255,255,0.16)')}>
        <span style={{ fontSize: label === '500' ? '33%' : '40%', fontWeight: 900, color: '#FFFFFF', letterSpacing: '-0.03em' }}>
          {label}
        </span>
      </span>
    );
  }
  if (compact === 'DXY') {
    return (
      <span style={wrapStyle('linear-gradient(145deg, #15803D, #14532D)', '1px solid rgba(74,222,128,0.35)')}>
        <span style={{ fontSize: '46%', fontWeight: 900, color: '#DCFCE7' }}>$</span>
      </span>
    );
  }
  if (compact === 'DE40' || compact === 'DE30' || compact === 'GER40' || compact === 'DAX') {
    return (
      <span style={wrapStyle('#111318', '1px solid rgba(255,255,255,0.12)')}>
        <span style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 3, display: 'flex' }}>
          <span style={{ flex: 1, backgroundColor: '#111111' }} />
          <span style={{ flex: 1, backgroundColor: '#DD0000' }} />
          <span style={{ flex: 1, backgroundColor: '#FFCE00' }} />
        </span>
        <span style={{ fontSize: '34%', fontWeight: 900, color: '#FFFFFF', marginTop: 2 }}>40</span>
      </span>
    );
  }
  if (compact === 'UK100' || compact === 'FTSE') {
    return <span style={wrapStyle('#012169')}>{renderFlagSvg('GBP', size, `uk-${uid}`)}</span>;
  }
  if (compact === 'JP225' || compact === 'NIKKEI') {
    return <span style={wrapStyle('#FFFFFF')}>{renderFlagSvg('JPY', size, `jp-${uid}`)}</span>;
  }

  // 4. US Big Tech Brand Marks
  if (compact === 'NVDA') {
    return (
      <span style={wrapStyle('#141A10', '1px solid rgba(118,185,0,0.38)')}>
        <svg width="64%" height="64%" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M3 12.2C5.4 8.2 9.4 6.5 14 7.1c3.1.4 5.5 2.1 7 4.7-1.9 3.4-5.4 5.4-9.5 5.1-3.4-.3-6.1-2-7.5-4.7zm4.2.1c1.3 1.7 3.2 2.6 5.4 2.4 2.1-.2 3.8-1.2 4.9-2.8-1.2-1.5-2.8-2.4-4.8-2.5-2.2-.1-4.1.9-5.5 2.9z" fill="#76B900" />
          <circle cx="12.6" cy="12" r="2.1" fill="#76B900" />
        </svg>
      </span>
    );
  }
  if (compact === 'AAPL') {
    return (
      <span style={wrapStyle('#17191F', '1px solid rgba(255,255,255,0.1)')}>
        <svg width="56%" height="56%" viewBox="0 0 24 24" fill="#FFFFFF" aria-hidden="true">
          <path d="M16.5 12.6c0-2.1 1.7-3.1 1.8-3.2-1-1.4-2.5-1.6-3-1.7-1.3-.1-2.5.8-3.1.8-.6 0-1.6-.7-2.7-.7-1.4 0-2.6.8-3.3 2-1.4 2.4-.4 6 1 8 .7 1 1.5 2.1 2.5 2 .9 0 1.4-.6 2.6-.6 1.2 0 1.6.6 2.7.6 1.1 0 1.8-1 2.5-2 .8-1.1 1.1-2.2 1.1-2.3 0 0-2.1-.8-2.1-2.9zm-2.1-6.2c.6-.7 1-1.7.9-2.6-.8 0-1.9.6-2.5 1.3-.5.6-1 1.6-.9 2.5.9.1 1.9-.5 2.5-1.2z" />
        </svg>
      </span>
    );
  }
  if (compact === 'TSLA') {
    return (
      <span style={wrapStyle('#E31937')}>
        <svg width="58%" height="58%" viewBox="0 0 24 24" fill="#FFFFFF" aria-hidden="true">
          <path d="M4.5 7.4c2.4-.9 4.9-1.3 7.5-1.3s5.1.4 7.5 1.3l-.9 1.6c-1.8-.5-3.4-.7-5-.8L12 19.6 10.4 8.2c-1.6.1-3.2.3-5 .8l-.9-1.6zM4 5.7C6.6 4.7 9.2 4.3 12 4.3s5.4.4 8 1.4l-.4 1c-2.4-.9-4.9-1.3-7.6-1.3s-5.2.4-7.6 1.3L4 5.7z" />
        </svg>
      </span>
    );
  }
  if (compact === 'MSFT') {
    return (
      <span style={wrapStyle('#17191F', '1px solid rgba(255,255,255,0.1)')}>
        <svg width="54%" height="54%" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="3" width="8.5" height="8.5" fill="#F25022" />
          <rect x="12.5" y="3" width="8.5" height="8.5" fill="#7FBA00" />
          <rect x="3" y="12.5" width="8.5" height="8.5" fill="#00A4EF" />
          <rect x="12.5" y="12.5" width="8.5" height="8.5" fill="#FFB900" />
        </svg>
      </span>
    );
  }
  if (compact === 'GOOGL' || compact === 'GOOG') {
    return (
      <span style={wrapStyle('#FFFFFF')}>
        <span style={{ fontSize: '50%', fontWeight: 900, color: '#4285F4' }}>G</span>
      </span>
    );
  }
  if (compact === 'AMZN') {
    return (
      <span style={wrapStyle('#131921', '1px solid rgba(255,153,0,0.35)')}>
        <span style={{ fontSize: '48%', fontWeight: 900, color: '#FF9900' }}>a</span>
      </span>
    );
  }
  if (compact === 'META') {
    return (
      <span style={wrapStyle('linear-gradient(135deg, #0081FB, #0064E0)')}>
        <span style={{ fontSize: '48%', fontWeight: 900, color: '#FFFFFF' }}>∞</span>
      </span>
    );
  }

  // 5. Indian NSE/BSE Indices & Blue-Chip Original Brand Marks
  if (compact.includes('NIFTYBANK') || compact.includes('BANKNIFTY')) {
    return (
      <span style={wrapStyle('linear-gradient(145deg, #0369A1, #0C4A6E)', '1px solid rgba(56,189,248,0.35)')}>
        <span style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 3, display: 'flex' }}>
          <span style={{ flex: 1, backgroundColor: '#FF9933' }} />
          <span style={{ flex: 1, backgroundColor: '#FFFFFF' }} />
          <span style={{ flex: 1, backgroundColor: '#138808' }} />
        </span>
        <span style={{ fontSize: '29%', fontWeight: 900, color: '#FFFFFF', letterSpacing: '-0.02em', marginTop: 2 }}>BNK</span>
      </span>
    );
  }
  if (compact.includes('NIFTY')) {
    return (
      <span style={wrapStyle('linear-gradient(145deg, #065F46, #064E3B)', '1px solid rgba(16,185,129,0.35)')}>
        <span style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 3, display: 'flex' }}>
          <span style={{ flex: 1, backgroundColor: '#FF9933' }} />
          <span style={{ flex: 1, backgroundColor: '#FFFFFF' }} />
          <span style={{ flex: 1, backgroundColor: '#138808' }} />
        </span>
        <span style={{ fontSize: '36%', fontWeight: 900, color: '#FFFFFF', marginTop: 2 }}>50</span>
      </span>
    );
  }
  if (compact.includes('SENSEX')) {
    return (
      <span style={wrapStyle('linear-gradient(145deg, #1E3A8A, #172554)', '1px solid rgba(250,204,21,0.4)')}>
        <span style={{ fontSize: '29%', fontWeight: 900, color: '#FACC15' }}>BSE</span>
      </span>
    );
  }
  if (compact === 'HDFCBANK' || compact === 'HDFC') {
    return (
      <span style={wrapStyle('#004C8F')}>
        <svg width="58%" height="58%" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3.5" y="3.5" width="17" height="17" fill="#ED232A" />
          <rect x="7" y="7" width="10" height="10" fill="#FFFFFF" />
          <rect x="9.5" y="9.5" width="5" height="5" fill="#004C8F" />
          <rect x="11" y="3.5" width="2" height="3.5" fill="#FFFFFF" />
          <rect x="11" y="17" width="2" height="3.5" fill="#FFFFFF" />
          <rect x="3.5" y="11" width="3.5" height="2" fill="#FFFFFF" />
          <rect x="17" y="11" width="3.5" height="2" fill="#FFFFFF" />
        </svg>
      </span>
    );
  }
  if (compact === 'SBIN' || compact === 'SBI') {
    return (
      <span style={wrapStyle('#1D63B8')}>
        <svg width="62%" height="62%" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="8.6" fill="#00B5EF" />
          <circle cx="12" cy="11.1" r="2.6" fill="#FFFFFF" />
          <rect x="10.9" y="12.4" width="2.2" height="8.2" fill="#FFFFFF" />
        </svg>
      </span>
    );
  }
  if (compact === 'RELIANCE') {
    return (
      <span style={wrapStyle('#0A2540', '1px solid rgba(212,175,55,0.45)')}>
        <svg width="58%" height="58%" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3.5c3.2 3.4 5.5 6.4 5.5 9.8a5.5 5.5 0 1 1-11 0c0-3.4 2.3-6.4 5.5-9.8z" fill="#D4AF37" />
          <path d="M12 8.2c1.7 2 2.8 3.8 2.8 5.6a2.8 2.8 0 1 1-5.6 0c0-1.8 1.1-3.6 2.8-5.6z" fill="#0A2540" />
        </svg>
      </span>
    );
  }
  if (compact === 'ICICIBANK') {
    return (
      <span style={wrapStyle('linear-gradient(145deg, #F37021, #B02A30)')}>
        <span style={{ fontSize: '50%', fontWeight: 900, fontStyle: 'italic', color: '#FFFFFF', fontFamily: 'Georgia, serif' }}>i</span>
      </span>
    );
  }
  if (compact === 'AXISBANK') {
    return (
      <span style={wrapStyle('#97144D')}>
        <span style={{ fontSize: '46%', fontWeight: 900, color: '#FFFFFF' }}>A</span>
      </span>
    );
  }
  if (compact === 'TCS' || compact === 'TATAMOTORS' || compact === 'TATASTEEL') {
    return (
      <span style={wrapStyle('#1B4F9C')}>
        <span style={{ fontSize: '34%', fontWeight: 900, color: '#FFFFFF' }}>{compact === 'TCS' ? 'TCS' : 'TATA'}</span>
      </span>
    );
  }
  if (compact === 'INFY') {
    return (
      <span style={wrapStyle('#007CC3')}>
        <span style={{ fontSize: '32%', fontWeight: 900, color: '#FFFFFF' }}>INFY</span>
      </span>
    );
  }
  if (compact === 'BHARTIARTL') {
    return (
      <span style={wrapStyle('#E40000')}>
        <span style={{ fontSize: '50%', fontWeight: 900, color: '#FFFFFF', fontStyle: 'italic' }}>a</span>
      </span>
    );
  }

  // 6. Crypto Original Brand Marks (BTCUSD, BTCUSDT, ETHUSD, SOLUSD, XRPUSD, BNBUSD, DOGEUSD, etc.)
  const cryptoBase = extractCryptoBase(clean);
  if (cryptoBase) {
    const spec = CRYPTO_MARK_REGISTRY[cryptoBase];
    return <span style={wrapStyle(spec.bg, spec.border)}>{spec.render(uid)}</span>;
  }

  // 7. Forex Pairs (Overlapping Dual Country Flag Circles — TradingView authentic!)
  const fxPair = extractForexPair(clean);
  if (fxPair) {
    const subSize = Math.round(size * 0.64);
    return (
      <span style={{ width: size, height: size, position: 'relative', display: 'inline-block', flexShrink: 0 }}>
        <span
          style={{
            position: 'absolute',
            left: 0,
            top: 1,
            width: subSize,
            height: subSize,
            borderRadius: 999,
            overflow: 'hidden',
            border: `1.5px solid ${ringColor}`,
            display: 'grid',
            placeItems: 'center',
            zIndex: 2,
          }}
        >
          {renderFlagSvg(fxPair[0], subSize - 2, `fxb-${uid}`)}
        </span>
        <span
          style={{
            position: 'absolute',
            right: 0,
            bottom: 1,
            width: subSize,
            height: subSize,
            borderRadius: 999,
            overflow: 'hidden',
            border: `1.5px solid ${ringColor}`,
            display: 'grid',
            placeItems: 'center',
            zIndex: 1,
          }}
        >
          {renderFlagSvg(fxPair[1], subSize - 2, `fxq-${uid}`)}
        </span>
      </span>
    );
  }

  // 8. Clean Deterministic Fallback Badge (with Indian flag hint if NSE/BSE)
  const fallbackLabel = (compact || 'SY').slice(0, 3);
  return (
    <span style={wrapStyle(hashTickerColor(compact || 'SYM'), isIndian ? '1px solid rgba(255,153,51,0.4)' : 'none')}>
      <span style={{ fontSize: fallbackLabel.length >= 3 ? '30%' : '38%', fontWeight: 800, color: '#FFFFFF', letterSpacing: '-0.02em' }}>
        {fallbackLabel}
      </span>
    </span>
  );
});

SymbolBrandIcon.displayName = 'SymbolBrandIcon';
