import React from 'react';
import type { DrawingToolId } from '../../chart-engine';

export interface ToolIconProps {
  size?: number;
  strokeWidth?: number;
  className?: string;
}

export interface DrawingToolItemMeta {
  id: DrawingToolId;
  label: string;
  Icon: React.ComponentType<ToolIconProps>;
}

const baseSvgProps = (size = 24, strokeWidth = 1.25, className?: string) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  className,
});

/* 1. Crosshair (TradingView exact open 4-line precision crosshair) */
export const CrosshairToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="12" y1="3" x2="12" y2="9.5" />
    <line x1="12" y1="14.5" x2="12" y2="21" />
    <line x1="3" y1="12" x2="9.5" y2="12" />
    <line x1="14.5" y1="12" x2="21" y2="12" />
  </svg>
);

export const CursorToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <path d="M5.5 3.5L18.5 11.5L12.5 13L10 19.5L5.5 3.5Z" />
  </svg>
);

/* 2. Trend Line */
export const TrendLineToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="6.5" y1="17.5" x2="17.5" y2="6.5" />
    <circle cx="5" cy="19" r="2" />
    <circle cx="19" cy="5" r="2" />
  </svg>
);

/* 3. Horizontal Line */
export const HLineToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="2.5" y1="12" x2="9.8" y2="12" />
    <circle cx="12" cy="12" r="2.2" />
    <line x1="14.2" y1="12" x2="21.5" y2="12" />
  </svg>
);

/* 4. Horizontal Ray */
export const HRayToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <circle cx="5.5" cy="12" r="2.2" />
    <line x1="8" y1="12" x2="21.5" y2="12" />
  </svg>
);

/* 5. Vertical Line */
export const VLineToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="12" y1="2.5" x2="12" y2="9.8" />
    <circle cx="12" cy="12" r="2.2" />
    <line x1="12" y1="14.2" x2="12" y2="21.5" />
  </svg>
);

/* 6. Ray */
export const RayToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <circle cx="5.5" cy="18.5" r="2" />
    <line x1="7" y1="17" x2="20" y2="4" />
  </svg>
);

/* 7. Gann & Fibonacci Icons (TradingView crisp geometry) */
export const FibBarsToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="3" y1="6" x2="18.5" y2="6" />
    <circle cx="19.5" cy="6" r="1.8" />
    <line x1="3" y1="10" x2="21" y2="10" />
    <line x1="5.5" y1="14" x2="21" y2="14" />
    <circle cx="4.5" cy="14" r="1.8" />
    <line x1="3" y1="18" x2="21" y2="18" />
  </svg>
);

export const TrendFibExtToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <polyline points="3.5,17 9.5,6.5 13.5,13" strokeDasharray="2 1.5" />
    <circle cx="3.5" cy="17" r="1.5" />
    <circle cx="9.5" cy="6.5" r="1.5" />
    <circle cx="13.5" cy="13" r="1.5" />
    <line x1="15" y1="8" x2="21" y2="8" />
    <line x1="15" y1="13" x2="21" y2="13" />
    <line x1="15" y1="18" x2="21" y2="18" />
  </svg>
);

export const FibChannelToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="3.5" y1="14.5" x2="15.5" y2="5.5" />
    <line x1="5.5" y1="17.5" x2="18.5" y2="7.8" />
    <line x1="8" y1="20" x2="20.5" y2="10.5" />
    <circle cx="5.5" cy="13" r="1.5" />
    <circle cx="15.5" cy="5.5" r="1.5" />
    <circle cx="13.5" cy="15.8" r="1.5" />
  </svg>
);

export const FibTimeZoneToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="4.5" y1="4" x2="4.5" y2="20" />
    <line x1="8" y1="4" x2="8" y2="20" />
    <line x1="12.5" y1="4" x2="12.5" y2="20" />
    <line x1="19" y1="4" x2="19" y2="20" />
    <circle cx="4.5" cy="15.5" r="1.5" />
    <circle cx="8" cy="9.5" r="1.5" />
  </svg>
);

export const GannBoxToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <rect x="4" y="4" width="16" height="16" rx="0.6" />
    <line x1="4" y1="12" x2="20" y2="12" />
    <line x1="12" y1="4" x2="12" y2="20" />
    <line x1="4" y1="8" x2="20" y2="8" strokeOpacity="0.6" />
    <line x1="4" y1="16" x2="20" y2="16" strokeOpacity="0.6" />
    <line x1="4" y1="20" x2="20" y2="4" strokeOpacity="0.65" />
  </svg>
);

export const GannFanToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <circle cx="4.5" cy="19.5" r="1.6" />
    <line x1="5.6" y1="18.4" x2="10" y2="4" />
    <line x1="5.8" y1="18.2" x2="16" y2="4.5" />
    <line x1="6" y1="18" x2="20.5" y2="8.5" />
    <line x1="6" y1="18.8" x2="21" y2="14.5" />
    <line x1="6.1" y1="19.5" x2="21" y2="19.5" />
  </svg>
);

/* 8. Geometric Shapes (3 vertical lines with circle knobs) */
export const GeometricShapesToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="6" y1="4" x2="6" y2="20" />
    <circle cx="6" cy="15" r="1.8" />
    <line x1="12" y1="4" x2="12" y2="20" />
    <circle cx="12" cy="9" r="1.8" />
    <line x1="18" y1="4" x2="18" y2="20" />
    <circle cx="18" cy="14" r="1.8" />
  </svg>
);

/* 9. Rectangle (Box with 4 corner hollow circles) */
export const RectangleToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <rect x="5.5" y="5.5" width="13" height="13" />
    <circle cx="5.5" cy="5.5" r="1.8" fill="var(--bg-panel, currentColor)" />
    <circle cx="18.5" cy="5.5" r="1.8" fill="var(--bg-panel, currentColor)" />
    <circle cx="18.5" cy="18.5" r="1.8" fill="var(--bg-panel, currentColor)" />
    <circle cx="5.5" cy="18.5" r="1.8" fill="var(--bg-panel, currentColor)" />
  </svg>
);

/* 10. Fixed Range Volume Profile / Volume Profile Icon */
export const FRVPToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    {/* Left vertical line with bottom circle */}
    <line x1="10.5" y1="4.5" x2="10.5" y2="18" />
    <circle cx="10.5" cy="18.5" r="1.8" />
    {/* 3 horizontal volume bars on left */}
    <line x1="6.5" y1="7" x2="10.5" y2="7" />
    <line x1="4" y1="10.5" x2="10.5" y2="10.5" />
    <line x1="7" y1="14" x2="10.5" y2="14" />
    {/* Right vertical line with top circle */}
    <line x1="17.5" y1="6.5" x2="17.5" y2="19.5" />
    <circle cx="17.5" cy="5.5" r="1.8" />
  </svg>
);

/* Anchored Volume Profile Icon */
export const AVPToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    {/* Anchor pin / circle at anchor point */}
    <circle cx="6" cy="17.5" r="1.8" />
    <line x1="6" y1="4.5" x2="6" y2="15.7" />
    {/* Horizontal volume profile bars originating from anchor */}
    <line x1="6" y1="7" x2="14" y2="7" />
    <line x1="6" y1="10" x2="19.5" y2="10" />
    <line x1="6" y1="13" x2="15.5" y2="13" />
    <line x1="6" y1="16" x2="11" y2="16" />
  </svg>
);

/* Anchored VWAP (±StdDev Bands) Icon */
export const AVWAPToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <circle cx="5" cy="17.5" r="1.8" />
    <line x1="5" y1="4.5" x2="5" y2="15.7" opacity="0.65" />
    <path d="M5 14 Q11 10 20 8" />
    <path d="M5 14 Q12 6.5 20 4.5" strokeDasharray="2 2" opacity="0.7" />
    <path d="M5 14 Q12 13.5 20 12" strokeDasharray="2 2" opacity="0.7" />
  </svg>
);

/* Anchored Delta Profile Icon (Center-based bidirectional Net Delta with Anchor Pin) */
export const ADPToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <circle cx="5" cy="17.5" r="1.8" />
    <line x1="5" y1="4" x2="5" y2="15.7" />
    {/* Center zero axis */}
    <line x1="14" y1="4" x2="14" y2="20" strokeDasharray="1.5 1.5" opacity="0.6" />
    {/* Negative delta bars (left from axis) */}
    <line x1="9" y1="7" x2="14" y2="7" stroke="#EF4444" strokeWidth={strokeWidth} />
    <line x1="11" y1="14" x2="14" y2="14" stroke="#EF4444" strokeWidth={strokeWidth} />
    {/* Positive delta bars (right from axis) */}
    <line x1="14" y1="10" x2="20" y2="10" stroke="#22C55E" strokeWidth={strokeWidth} />
    <line x1="14" y1="17" x2="18" y2="17" stroke="#22C55E" strokeWidth={strokeWidth} />
  </svg>
);

/* Fixed Range Delta Profile Icon (Boundaries with Center-based Bidirectional Delta) */
export const FRDPToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    {/* Left boundary with bottom pin */}
    <line x1="4" y1="4" x2="4" y2="17.5" stroke="#22C55E" opacity="0.7" />
    <circle cx="4" cy="18" r="1.5" fill="#22C55E" />
    {/* Right boundary with top pin */}
    <line x1="20" y1="6.5" x2="20" y2="20" stroke="#22C55E" opacity="0.7" />
    <circle cx="20" cy="5" r="1.5" fill="#22C55E" />
    {/* Center zero axis */}
    <line x1="12" y1="4" x2="12" y2="20" strokeDasharray="1.5 1.5" opacity="0.5" />
    {/* Delta bars */}
    <line x1="7" y1="8" x2="12" y2="8" stroke="#EF4444" strokeWidth={strokeWidth} />
    <line x1="12" y1="12" x2="18" y2="12" stroke="#22C55E" strokeWidth={strokeWidth} />
    <line x1="9" y1="16" x2="12" y2="16" stroke="#EF4444" strokeWidth={strokeWidth} />
  </svg>
);

/* 11. Short Position (2 lines with left circles and letter S) */
export const ShortPositionToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="8" y1="6" x2="21" y2="6" />
    <circle cx="6" cy="6" r="1.8" />
    <line x1="8" y1="18" x2="21" y2="18" />
    <circle cx="6" cy="18" r="1.8" />
    <text
      x="14"
      y="14.5"
      fontSize="9"
      fontWeight={400}
      fontFamily="var(--font-ui)"
      textAnchor="middle"
      fill="currentColor"
      stroke="none"
    >
      S
    </text>
  </svg>
);

/* 12. Long Position (2 lines with left circles and letter L) */
export const LongPositionToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="8" y1="6" x2="21" y2="6" />
    <circle cx="6" cy="6" r="1.8" />
    <line x1="8" y1="18" x2="21" y2="18" />
    <circle cx="6" cy="18" r="1.8" />
    <text
      x="14"
      y="14.5"
      fontSize="9"
      fontWeight={400}
      fontFamily="var(--font-ui)"
      textAnchor="middle"
      fill="currentColor"
      stroke="none"
    >
      L
    </text>
  </svg>
);

/* 13. Brush (Teardrop artistic paintbrush) */
export const BrushToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <path d="M19 4 C20.5 3 21.5 4 20.5 5.5 L12.5 13.5 C11 15 9.5 15.5 8 16.5 C6.5 17.5 5 18.5 4.5 18 C4 17.5 5 16 6 14.5 C7 13 7.5 11.5 9 10 Z" />
    <path d="M14 8 L16.5 10.5" />
  </svg>
);

/* 14. Path (Polyline with 3 node circles and arrowhead) */
export const PathToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <circle cx="4.5" cy="18" r="1.8" />
    <circle cx="10" cy="10" r="1.8" />
    <circle cx="14.5" cy="15" r="1.8" />
    <line x1="5.8" y1="16.5" x2="8.7" y2="11.5" />
    <line x1="11.2" y1="11.2" x2="13.3" y2="13.8" />
    <line x1="15.8" y1="13.8" x2="19.5" y2="6.5" />
    <polyline points="16,6 20,6 20,10" />
  </svg>
);

/* 15. Text Annotation (Serif capital T) */
export const TextToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <path d="M5.5 7 L5.5 5 L18.5 5 L18.5 7" />
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="9" y1="19" x2="15" y2="19" />
  </svg>
);

/* 16. Price Range / Measure */
export const PriceRangeToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="5" y1="4.5" x2="19" y2="4.5" />
    <line x1="5" y1="19.5" x2="19" y2="19.5" />
    <line x1="12" y1="17.5" x2="12" y2="7.5" />
    <polyline points="8.5,10.5 12,7 15.5,10.5" />
  </svg>
);

/* 17. Date Range */
export const DateRangeToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="4.5" y1="5" x2="4.5" y2="19" />
    <line x1="19.5" y1="5" x2="19.5" y2="19" />
    <line x1="6.5" y1="12" x2="16.8" y2="12" />
    <polyline points="13.5,8.5 17,12 13.5,15.5" />
  </svg>
);

/* 18. Emoji / Smiley Face */
export const SmileyToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <circle cx="12" cy="12" r="9" />
    <circle cx="9" cy="10" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="15" cy="10" r="1.2" fill="currentColor" stroke="none" />
    <path d="M8.5 14.5 C10 17 14 17 15.5 14.5" />
  </svg>
);

/* 19. Measure Ruler */
export const MeasureRulerToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <path d="M4.5 17.5 L17.5 4.5 L20 7 L7 20 Z" />
    <line x1="9" y1="13" x2="11.5" y2="10.5" />
    <line x1="12" y1="16" x2="14.5" y2="13.5" />
    <line x1="15" y1="19" x2="17.5" y2="16.5" />
  </svg>
);

/* 20. Zoom In */
export const ZoomInToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <circle cx="11" cy="11" r="7" />
    <line x1="16" y1="16" x2="21" y2="21" />
    <line x1="11" y1="8" x2="11" y2="14" />
    <line x1="8" y1="11" x2="14" y2="11" />
  </svg>
);

/* 21. Magnet */
export const MagnetToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <path d="M6 4.5 L6 13 C6 16.3 8.7 19 12 19 C15.3 19 18 16.3 18 13 L18 4.5" />
    <line x1="6" y1="8.5" x2="10" y2="8.5" />
    <line x1="14" y1="8.5" x2="18" y2="8.5" />
    <path d="M10 4.5 L10 13 C10 14.1 10.9 15 12 15 C13.1 15 14 14.1 14 13 L14 4.5" />
  </svg>
);

/* 22. Stay in Drawing Mode (Pencil with Lock) */
export const DrawLockToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <path d="M15 3.5 L19.5 8 L8.5 19 L4 19.5 L4.5 15 Z" />
    <rect x="14.5" y="14.5" width="6.5" height="5" rx="0.8" />
    <path d="M16 14.5 V12.5 C16 11.7 16.7 11 17.5 11 C18.3 11 19 11.7 19 12.5 V14.5" />
  </svg>
);

/* 23. Lock All Drawings (Padlock) */
export const LockDrawingsToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <rect x="5.5" y="10" width="13" height="10" rx="1.5" />
    <path d="M8.5 10 V6 C8.5 4 10 2.5 12 2.5 C14 2.5 15.5 4 15.5 6 V10" />
  </svg>
);

export const UnlockDrawingsToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <rect x="5.5" y="10" width="13" height="10" rx="1.5" />
    <path d="M8.5 10 V6 C8.5 4 10 2.5 12 2.5 C14 2.5 15.5 4 15.5 6" />
  </svg>
);

/* 24. Hide All Drawings (Eye with Brush) */
export const HideDrawingsToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <path d="M2.5 11.5 C5.5 6.5 18.5 6.5 21.5 11.5 C18.5 16.5 5.5 16.5 2.5 11.5 Z" />
    <circle cx="12" cy="11.5" r="3" />
    <path d="M15 17 L18.5 20.5" />
    <path d="M16.5 19 L19 19.5" />
  </svg>
);

/* 25. Trash Can */
export const TrashToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <path d="M4 6 H20" />
    <path d="M9 3.5 H15" />
    <path d="M6 6 L7 20 H17 L18 6" />
  </svg>
);

/* 26. Fixed Range V·D·T Profile (Volume · Delta · Time synchronized columns inside range brackets) */
export const FRVDTToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="3.5" y1="4.5" x2="3.5" y2="19.5" strokeDasharray="2 1.5" />
    <line x1="20.5" y1="4.5" x2="20.5" y2="19.5" strokeDasharray="2 1.5" />
    {/* Volume column (left) */}
    <rect x="6" y="7" width="3.2" height="2" rx="0.4" fill="currentColor" stroke="none" />
    <rect x="6" y="10.5" width="4.4" height="2.4" rx="0.4" fill="currentColor" stroke="none" />
    <rect x="6" y="14.5" width="2.6" height="2" rx="0.4" fill="currentColor" stroke="none" />
    {/* Delta column (middle) */}
    <rect x="11.5" y="7" width="2.2" height="2" rx="0.4" fill="#34D399" stroke="none" />
    <rect x="11.5" y="10.5" width="3" height="2.4" rx="0.4" fill="#34D399" stroke="none" />
    <rect x="11.5" y="14.5" width="2" height="2" rx="0.4" fill="#FB7185" stroke="none" />
    {/* Time column (right) */}
    <rect x="15.7" y="7" width="2.2" height="2" rx="0.4" fill="#A78BFA" stroke="none" />
    <rect x="15.7" y="10.5" width="2.8" height="2.4" rx="0.4" fill="#A78BFA" stroke="none" />
    <rect x="15.7" y="14.5" width="2" height="2" rx="0.4" fill="#A78BFA" stroke="none" />
  </svg>
);

/* PATTERNS, ELLIOTT WAVES & CYCLES (TOP 7 TRADINGVIEW SUITE) */
export const XabcdPatternToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M5 19.5 L9.5 8.5 L14 15.5 L18.5 7 L23 18.5" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    <path d="M5 19.5 L14 15.5 M9.5 8.5 L18.5 7 M14 15.5 L23 18.5" stroke="currentColor" strokeWidth={strokeWidth * 0.72} strokeDasharray="2 2" opacity="0.72" />
    <circle cx="5" cy="19.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="9.5" cy="8.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="14" cy="15.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="18.5" cy="7" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="23" cy="18.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
  </svg>
);

export const HeadAndShouldersToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M4 21 L7.5 13 L10.5 18 L14 7 L17.5 18 L20.5 13 L24 21" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    <line x1="6" y1="18" x2="22" y2="18" stroke="currentColor" strokeWidth={strokeWidth * 0.85} strokeDasharray="2.2 2" opacity="0.8" />
    <circle cx="7.5" cy="13" r="1.4" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.85} />
    <circle cx="14" cy="7" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.85} />
    <circle cx="20.5" cy="13" r="1.4" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.85} />
  </svg>
);

export const AbcdPatternToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M5.5 20.5 L11.5 9.5 L16.5 16.5 L22.5 7.5" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    <path d="M5.5 20.5 L16.5 16.5 M11.5 9.5 L22.5 7.5" stroke="currentColor" strokeWidth={strokeWidth * 0.72} strokeDasharray="2 2" opacity="0.72" />
    <circle cx="5.5" cy="20.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="11.5" cy="9.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="16.5" cy="16.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="22.5" cy="7.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
  </svg>
);

export const TrianglePatternToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M6 20 L11.5 7.5 L17 18.5 L22.5 12" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    <path d="M6 20 L17 18.5 M11.5 7.5 L22.5 12" stroke="currentColor" strokeWidth={strokeWidth * 0.9} strokeLinecap="round" opacity="0.82" />
    <circle cx="6" cy="20" r="1.4" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.85} />
    <circle cx="11.5" cy="7.5" r="1.4" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.85} />
    <circle cx="17" cy="18.5" r="1.4" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.85} />
    <circle cx="22.5" cy="12" r="1.4" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.85} />
  </svg>
);

export const ElliottImpulseToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M4.5 21.5 L9 14 L12 17.5 L16.5 9.5 L19.5 13.5 L23.5 6.5" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    <circle cx="9" cy="14" r="1.3" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.85} />
    <circle cx="16.5" cy="9.5" r="1.3" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.85} />
    <circle cx="23.5" cy="6.5" r="1.3" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.85} />
    <text x="7.5" y="10.5" fill="currentColor" fontSize="6.5" fontWeight="700" fontFamily="sans-serif">1</text>
    <text x="19" y="21.5" fill="currentColor" fontSize="6.5" fontWeight="700" fontFamily="sans-serif">5</text>
  </svg>
);

export const ElliottCorrectionToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M5 10 L11.5 19.5 L17 12.5 L23 20.5" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    <circle cx="11.5" cy="19.5" r="1.4" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.85} />
    <circle cx="17" cy="12.5" r="1.4" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.85} />
    <circle cx="23" cy="20.5" r="1.4" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.85} />
    <text x="6.5" y="9" fill="currentColor" fontSize="6.5" fontWeight="700" fontFamily="sans-serif">A</text>
    <text x="19.5" y="11" fill="currentColor" fontSize="6.5" fontWeight="700" fontFamily="sans-serif">C</text>
  </svg>
);

export const CyclicLinesToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <line x1="6.5" y1="5" x2="6.5" y2="23" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <line x1="14" y1="5" x2="14" y2="23" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <line x1="21.5" y1="5" x2="21.5" y2="23" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <circle cx="6.5" cy="17.5" r="1.7" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth} />
    <circle cx="14" cy="11.5" r="1.7" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth} />
  </svg>
);

/* BRUSHES, ARROWS & GEOMETRIC SHAPES (TRADINGVIEW SUITE) */
export const HighlighterToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M16.8 5.2 L22.8 11.2 L12.4 21.6 L6.4 15.6 Z" stroke="currentColor" strokeWidth={strokeWidth} strokeLinejoin="round" />
    <path d="M6.4 15.6 L4.5 22 L10.9 20.1" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    <line x1="13" y1="22.5" x2="23.5" y2="22.5" stroke="currentColor" strokeWidth={strokeWidth * 1.3} strokeLinecap="round" opacity="0.7" />
  </svg>
);

export const ArrowMarkerToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M6 22 L17.5 10.5 M13 8.5 L21.5 6.5 L19.5 15 Z" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const ArrowLineToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <line x1="6.5" y1="21.5" x2="21.5" y2="6.5" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <path d="M14.5 6.5 H21.5 V13.5" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    <circle cx="6.5" cy="21.5" r="1.7" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth} />
  </svg>
);

export const ArrowMarkUpToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M14 5.5 L21.5 13.5 H17 V22.5 H11 V13.5 H6.5 Z" stroke="currentColor" strokeWidth={strokeWidth} strokeLinejoin="round" />
  </svg>
);

export const ArrowMarkDownToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M14 22.5 L6.5 14.5 H11 V5.5 H17 V14.5 H21.5 Z" stroke="currentColor" strokeWidth={strokeWidth} strokeLinejoin="round" />
  </svg>
);

export const RotatedRectangleToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <polygon points="5.5,14.5 15.5,6.5 22.5,13.5 12.5,21.5" stroke="currentColor" strokeWidth={strokeWidth} strokeLinejoin="round" />
    <circle cx="5.5" cy="14.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="15.5" cy="6.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="12.5" cy="21.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
  </svg>
);

export const CircleToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <circle cx="14" cy="14" r="8.5" stroke="currentColor" strokeWidth={strokeWidth} />
    <circle cx="14" cy="14" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="20" cy="8" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
  </svg>
);

export const EllipseToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <ellipse cx="14" cy="14" rx="9.5" ry="5.5" transform="rotate(-18 14 14)" stroke="currentColor" strokeWidth={strokeWidth} />
    <circle cx="5.2" cy="16.8" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="22.8" cy="11.2" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
  </svg>
);

export const PolylineToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M6 20 L10 8 L17 13 L22 7 L20 21 Z" stroke="currentColor" strokeWidth={strokeWidth} strokeLinejoin="round" />
    <circle cx="6" cy="20" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="10" cy="8" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="17" cy="13" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="22" cy="7" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
  </svg>
);

export const TriangleShapeToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <polygon points="14,6 22.5,21 5.5,21" stroke="currentColor" strokeWidth={strokeWidth} strokeLinejoin="round" />
    <circle cx="14" cy="6" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="22.5" cy="21" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="5.5" cy="21" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
  </svg>
);

export const ArcToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M5.5 20.5 Q14 5.5 22.5 20.5" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <circle cx="5.5" cy="20.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="14" cy="13" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="22.5" cy="20.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
  </svg>
);

export const CurveToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M5.5 21 C7 9 16 7 22.5 11.5" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <circle cx="5.5" cy="21" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="22.5" cy="11.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
  </svg>
);

export const DoubleCurveToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M5 19.5 C9.5 6 18.5 22 23 8.5" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <circle cx="5" cy="19.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="14" cy="14" r="1.4" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="23" cy="8.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
  </svg>
);

/* TEXT & ANNOTATIONS SUITE (7 NEW TRADINGVIEW TOOLS) */
export const AnchoredTextToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M6.5 7.5 H19.5 M13 7.5 V20.5 M10 20.5 H16" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <circle cx="20.5" cy="19.5" r="2.2" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <path d="M20.5 14.5 V17.3 M18 21.5 Q20.5 23.5 23 21.5" stroke="currentColor" strokeWidth={strokeWidth * 0.85} strokeLinecap="round" />
  </svg>
);

export const NoteToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <rect x="6" y="5.5" width="16" height="12.5" rx="2" stroke="currentColor" strokeWidth={strokeWidth} />
    <path d="M9.5 10 H18.5 M9.5 13.5 H15.5" stroke="currentColor" strokeWidth={strokeWidth * 0.9} strokeLinecap="round" />
    <path d="M11 18 L8 22.5" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <circle cx="7.5" cy="23" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
  </svg>
);

export const PriceNoteToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <rect x="7" y="5.5" width="15.5" height="9.5" rx="2" stroke="currentColor" strokeWidth={strokeWidth} />
    <path d="M10.5 10.2 H19" stroke="currentColor" strokeWidth={strokeWidth * 0.9} strokeLinecap="round" />
    <path d="M11.5 15 L7.5 21.5" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <circle cx="7" cy="22" r="1.7" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.95} />
  </svg>
);

export const CalloutToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M8 6.5 H21.5 A1.5 1.5 0 0 1 23 8 V15.5 A1.5 1.5 0 0 1 21.5 17 H14 L7 22.5 L9.5 17 H8 A1.5 1.5 0 0 1 6.5 15.5 V8 A1.5 1.5 0 0 1 8 6.5 Z" stroke="currentColor" strokeWidth={strokeWidth} strokeLinejoin="round" />
    <path d="M10.5 11.5 H19" stroke="currentColor" strokeWidth={strokeWidth * 0.85} strokeLinecap="round" />
  </svg>
);

export const CommentToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M6.5 7.5 A2 2 0 0 1 8.5 5.5 H19.5 A2 2 0 0 1 21.5 7.5 V15.5 A2 2 0 0 1 19.5 17.5 H12.5 L8.5 22 V17.5 H8.5 A2 2 0 0 1 6.5 15.5 Z" stroke="currentColor" strokeWidth={strokeWidth} strokeLinejoin="round" />
    <circle cx="11" cy="11.5" r="1" fill="currentColor" />
    <circle cx="14" cy="11.5" r="1" fill="currentColor" />
    <circle cx="17" cy="11.5" r="1" fill="currentColor" />
  </svg>
);

export const PriceLabelToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M5.5 14 L10.5 9 H21.5 A1.5 1.5 0 0 1 23 10.5 V17.5 A1.5 1.5 0 0 1 21.5 19 H10.5 Z" stroke="currentColor" strokeWidth={strokeWidth} strokeLinejoin="round" />
    <circle cx="11.5" cy="14" r="1.2" fill="currentColor" />
    <path d="M15 14 H19.5" stroke="currentColor" strokeWidth={strokeWidth * 0.9} strokeLinecap="round" />
  </svg>
);

export const FlagMarkToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <line x1="8.5" y1="5.5" x2="8.5" y2="23" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <path d="M8.5 6.5 L21.5 10.5 L8.5 15 Z" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth={strokeWidth} strokeLinejoin="round" />
  </svg>
);

/* LINES & CHANNELS SUITE (5 NEW TRADINGVIEW TOOLS) */
export const ParallelChannelToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <line x1="5" y1="16" x2="21" y2="6" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <line x1="7" y1="22" x2="23" y2="12" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <line x1="6" y1="19" x2="22" y2="9" stroke="currentColor" strokeWidth={strokeWidth * 0.75} strokeDasharray="2 2" opacity="0.7" />
    <circle cx="8" cy="14.1" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="18" cy="7.9" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="15" cy="17" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
  </svg>
);

export const ExtendedLineToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <line x1="4" y1="23" x2="24" y2="5" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <circle cx="10.5" cy="17.1" r="1.6" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.95} />
    <circle cx="17.5" cy="10.8" r="1.6" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.95} />
  </svg>
);

export const InfoLineToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <line x1="5.5" y1="21.5" x2="18.5" y2="8.5" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <circle cx="5.5" cy="21.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="18.5" cy="8.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <rect x="13.5" y="15.5" width="9.5" height="7" rx="1.3" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <line x1="16" y1="19" x2="20.5" y2="19" stroke="currentColor" strokeWidth={strokeWidth * 0.85} strokeLinecap="round" />
  </svg>
);

export const TrendAngleToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <line x1="5.5" y1="21" x2="22.5" y2="7" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <line x1="5.5" y1="21" x2="23" y2="21" stroke="currentColor" strokeWidth={strokeWidth * 0.85} strokeDasharray="2.2 2" opacity="0.8" />
    <path d="M13.5 21 A8 8 0 0 0 11.7 15.9" stroke="currentColor" strokeWidth={strokeWidth * 0.95} fill="none" />
    <circle cx="5.5" cy="21" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="22.5" cy="7" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
  </svg>
);

export const CrossLineToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <line x1="4" y1="14" x2="24" y2="14" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <line x1="14" y1="4" x2="14" y2="24" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <circle cx="14" cy="14" r="2" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth} />
  </svg>
);

/* PREDICTION & MEASUREMENT SUITE (4 NEW TRADINGVIEW TOOLS) */
export const DateAndPriceRangeToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <rect x="6" y="6" width="16" height="16" rx="1.2" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <line x1="14" y1="8.5" x2="14" y2="19.5" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <path d="M11.5 11 L14 8.5 L16.5 11 M11.5 17 L14 19.5 L16.5 17" stroke="currentColor" strokeWidth={strokeWidth * 0.85} strokeLinecap="round" strokeLinejoin="round" />
    <line x1="8.5" y1="14" x2="19.5" y2="14" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <path d="M11 11.5 L8.5 14 L11 16.5 M17 11.5 L19.5 14 L17 16.5" stroke="currentColor" strokeWidth={strokeWidth * 0.85} strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const ForecastToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M5.5 20.5 L21.5 7.5" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <path d="M15.5 7.5 H21.5 V13.5" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    <rect x="6" y="7.5" width="15.5" height="13" rx="1.2" stroke="currentColor" strokeWidth={strokeWidth * 0.75} strokeDasharray="2 2" opacity="0.65" />
    <circle cx="5.5" cy="20.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
  </svg>
);

export const BarsPatternToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M5 18 V12 M9 20 V9 M13 17 V11" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    <path d="M17 15 V9 M21 17 V6 M24 14 V8" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" opacity="0.6" strokeDasharray="1.8 1.5" />
    <path d="M14.5 21 H22.5 M20 18.5 L22.5 21 L20 23.5" stroke="currentColor" strokeWidth={strokeWidth * 0.85} strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const ProjectionToolIcon: React.FC<ToolIconProps> = ({ size = 20, strokeWidth = 1.5, className }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path d="M6 21 L18.5 7.5 A14 14 0 0 1 23 19.5 Z" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeWidth={strokeWidth} strokeLinejoin="round" />
    <circle cx="6" cy="21" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="18.5" cy="7.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
    <circle cx="23" cy="19.5" r="1.5" fill="var(--bg-sidebar, #131722)" stroke="currentColor" strokeWidth={strokeWidth * 0.9} />
  </svg>
);

/* TOOL COLLECTIONS */
export const PRIMARY_DRAWING_TOOLS: readonly DrawingToolItemMeta[] = [
  { id: 'crosshair', label: 'Crosshair', Icon: CrosshairToolIcon },
  { id: 'cursor', label: 'Cursor (Hide Crosshair)', Icon: CursorToolIcon },
];

export const LINE_DRAWING_TOOLS: readonly DrawingToolItemMeta[] = [
  { id: 'trendline', label: 'Trend Line', Icon: TrendLineToolIcon },
  { id: 'ray', label: 'Ray', Icon: RayToolIcon },
  { id: 'infoLine', label: 'Info Line', Icon: InfoLineToolIcon },
  { id: 'extendedLine', label: 'Extended Line', Icon: ExtendedLineToolIcon },
  { id: 'trendAngle', label: 'Trend Angle', Icon: TrendAngleToolIcon },
  { id: 'hline', label: 'Horizontal Line', Icon: HLineToolIcon },
  { id: 'hray', label: 'Horizontal Ray', Icon: HRayToolIcon },
  { id: 'vline', label: 'Vertical Line', Icon: VLineToolIcon },
  { id: 'crossLine', label: 'Cross Line', Icon: CrossLineToolIcon },
  { id: 'parallelChannel', label: 'Parallel Channel', Icon: ParallelChannelToolIcon },
];

export const POSITION_DRAWING_TOOLS: readonly DrawingToolItemMeta[] = [
  { id: 'longPosition', label: 'Long Position', Icon: LongPositionToolIcon },
  { id: 'shortPosition', label: 'Short Position', Icon: ShortPositionToolIcon },
  { id: 'forecast', label: 'Forecast', Icon: ForecastToolIcon },
  { id: 'barsPattern', label: 'Bars Pattern', Icon: BarsPatternToolIcon },
  { id: 'projection', label: 'Projection', Icon: ProjectionToolIcon },
  { id: 'measure', label: 'Price Range', Icon: PriceRangeToolIcon },
  { id: 'dateRange', label: 'Date Range', Icon: DateRangeToolIcon },
  { id: 'dateAndPriceRange', label: 'Date & Price Range', Icon: DateAndPriceRangeToolIcon },
  { id: 'path', label: 'Path', Icon: PathToolIcon },
  { id: 'frvp', label: 'Fixed Range Volume Profile', Icon: FRVPToolIcon },
  { id: 'frvdt', label: 'Fixed Range V·D·T Profile', Icon: FRVDTToolIcon },
  { id: 'avp', label: 'Anchored Volume Profile', Icon: AVPToolIcon },
  { id: 'avwap', label: 'Anchored VWAP (±σ Bands)', Icon: AVWAPToolIcon },
  { id: 'adp', label: 'Anchored Delta Profile', Icon: ADPToolIcon },
  { id: 'frdp', label: 'Fixed Range Delta Profile', Icon: FRDPToolIcon },
];

export const BRUSH_TEXT_DRAWING_TOOLS: readonly DrawingToolItemMeta[] = [
  { id: 'brush', label: 'Brush', Icon: BrushToolIcon },
  { id: 'highlighter', label: 'Highlighter', Icon: HighlighterToolIcon },
  { id: 'text', label: 'Text Annotation', Icon: TextToolIcon },
];

export const ARROW_DRAWING_TOOLS: readonly DrawingToolItemMeta[] = [
  { id: 'arrowMarker', label: 'Arrow Marker', Icon: ArrowMarkerToolIcon },
  { id: 'arrow', label: 'Arrow', Icon: ArrowLineToolIcon },
  { id: 'arrowMarkUp', label: 'Arrow Mark Up', Icon: ArrowMarkUpToolIcon },
  { id: 'arrowMarkDown', label: 'Arrow Mark Down', Icon: ArrowMarkDownToolIcon },
];

export const GEOMETRIC_SHAPE_DRAWING_TOOLS: readonly DrawingToolItemMeta[] = [
  { id: 'rectangle', label: 'Rectangle', Icon: RectangleToolIcon },
  { id: 'rotatedRectangle', label: 'Rotated Rectangle', Icon: RotatedRectangleToolIcon },
  { id: 'path', label: 'Path', Icon: PathToolIcon },
  { id: 'circle', label: 'Circle', Icon: CircleToolIcon },
  { id: 'ellipse', label: 'Ellipse', Icon: EllipseToolIcon },
  { id: 'polyline', label: 'Polyline', Icon: PolylineToolIcon },
  { id: 'triangle', label: 'Triangle', Icon: TriangleShapeToolIcon },
  { id: 'arc', label: 'Arc', Icon: ArcToolIcon },
  { id: 'curve', label: 'Curve', Icon: CurveToolIcon },
  { id: 'doubleCurve', label: 'Double Curve', Icon: DoubleCurveToolIcon },
];

export const FIB_GANN_DRAWING_TOOLS: readonly DrawingToolItemMeta[] = [
  { id: 'fibRetracement', label: 'Fib Retracement', Icon: FibBarsToolIcon },
  { id: 'trendFibExtension', label: 'Trend-Based Fib Extension', Icon: TrendFibExtToolIcon },
  { id: 'fibChannel', label: 'Fib Channel', Icon: FibChannelToolIcon },
  { id: 'fibTimeZone', label: 'Fib Time Zone', Icon: FibTimeZoneToolIcon },
  { id: 'gannBox', label: 'Gann Box', Icon: GannBoxToolIcon },
  { id: 'gannFan', label: 'Gann Fan', Icon: GannFanToolIcon },
];

export const PATTERN_WAVE_CYCLE_DRAWING_TOOLS: readonly DrawingToolItemMeta[] = [
  { id: 'xabcdPattern', label: 'XABCD Pattern', Icon: XabcdPatternToolIcon },
  { id: 'headAndShoulders', label: 'Head and Shoulders', Icon: HeadAndShouldersToolIcon },
  { id: 'abcdPattern', label: 'ABCD Pattern', Icon: AbcdPatternToolIcon },
  { id: 'trianglePattern', label: 'Triangle Pattern', Icon: TrianglePatternToolIcon },
  { id: 'elliottImpulse', label: 'Elliott Impulse Wave (12345)', Icon: ElliottImpulseToolIcon },
  { id: 'elliottCorrection', label: 'Elliott Correction Wave (ABC)', Icon: ElliottCorrectionToolIcon },
  { id: 'cyclicLines', label: 'Cyclic Lines', Icon: CyclicLinesToolIcon },
];

export const TEXT_ANNOTATION_DRAWING_TOOLS: readonly DrawingToolItemMeta[] = [
  { id: 'text', label: 'Text', Icon: TextToolIcon },
  { id: 'anchoredText', label: 'Anchored Text', Icon: AnchoredTextToolIcon },
  { id: 'note', label: 'Note', Icon: NoteToolIcon },
  { id: 'priceNote', label: 'Price Note', Icon: PriceNoteToolIcon },
  { id: 'callout', label: 'Callout', Icon: CalloutToolIcon },
  { id: 'comment', label: 'Comment', Icon: CommentToolIcon },
  { id: 'priceLabel', label: 'Price Label', Icon: PriceLabelToolIcon },
  { id: 'flagMark', label: 'Flag Mark', Icon: FlagMarkToolIcon },
];

export const ANNOTATION_DRAWING_TOOLS: readonly DrawingToolItemMeta[] = [
  ...FIB_GANN_DRAWING_TOOLS,
  ...PATTERN_WAVE_CYCLE_DRAWING_TOOLS,
  ...ARROW_DRAWING_TOOLS,
  ...GEOMETRIC_SHAPE_DRAWING_TOOLS,
  ...TEXT_ANNOTATION_DRAWING_TOOLS,
];

export const ALL_DRAWING_TOOLS_META_MAP = new Map<string, DrawingToolItemMeta>(
  [
    ...PRIMARY_DRAWING_TOOLS,
    ...LINE_DRAWING_TOOLS,
    ...BRUSH_TEXT_DRAWING_TOOLS,
    ...ANNOTATION_DRAWING_TOOLS,
    ...POSITION_DRAWING_TOOLS,
  ].map((t) => [t.id, t]),
);
