export type MobileFontId =
  | 'din'
  | 'fintech'
  | 'mono'
  | 'geometric'
  | 'humanist'
  | 'editorial';

export interface MobileFontPreset {
  id: MobileFontId;
  name: string;
  shortLabel: string;
  vibe: string;
  uiFont: string;
  numFont: string;
  tracking: string;
}

export const MOBILE_FONT_STORAGE_KEY = 'tradingiceberg_mobile_font_v1';

export const MOBILE_FONT_PRESETS: readonly MobileFontPreset[] = [
  {
    id: 'din',
    name: 'Swiss DIN Pro',
    shortLabel: 'Swiss DIN',
    vibe: 'Sharp condensed terminal',
    uiFont: "'Bahnschrift', 'Roboto Condensed', 'sans-serif-condensed', 'Segoe UI', sans-serif",
    numFont: "'Bahnschrift', 'Roboto Condensed', 'sans-serif-condensed', monospace",
    tracking: '0.02em',
  },
  {
    id: 'fintech',
    name: 'Fintech Hybrid',
    shortLabel: 'Fintech',
    vibe: 'Clean UI + mono prices',
    uiFont: "'Inter', 'Segoe UI', Roboto, -apple-system, sans-serif",
    numFont: "'JetBrains Mono', 'Roboto Mono', 'Consolas', monospace",
    tracking: '-0.01em',
  },
  {
    id: 'mono',
    name: 'Quant Mono',
    shortLabel: 'Quant Mono',
    vibe: 'Institutional / coder-trader',
    uiFont: "'JetBrains Mono', 'Roboto Mono', 'Consolas', monospace",
    numFont: "'JetBrains Mono', 'Roboto Mono', 'Consolas', monospace",
    tracking: '0em',
  },
  {
    id: 'geometric',
    name: 'Futuristic Geometric',
    shortLabel: 'Geometric',
    vibe: 'Wide modern fintech circles',
    uiFont: "'Century Gothic', 'sans-serif-medium', 'Trebuchet MS', sans-serif",
    numFont: "'Bahnschrift', 'Roboto Condensed', 'sans-serif-medium', sans-serif",
    tracking: '0.02em',
  },
  {
    id: 'humanist',
    name: 'Smooth Modern',
    shortLabel: 'Modern',
    vibe: 'Soft high-legibility mobile',
    uiFont: "'Candara', 'Trebuchet MS', 'sans-serif-light', Roboto, sans-serif",
    numFont: "'Bahnschrift', 'Roboto', sans-serif",
    tracking: '0.01em',
  },
  {
    id: 'editorial',
    name: 'Luxury Private Desk',
    shortLabel: 'Editorial',
    vibe: 'Serif headings + mono numbers',
    uiFont: "'Georgia', 'Noto Serif', 'Droid Serif', serif",
    numFont: "'Bahnschrift', 'Roboto Mono', monospace",
    tracking: '0.01em',
  },
] as const;

export function getMobileFontPreset(id?: string | null): MobileFontPreset {
  if (!id) return MOBILE_FONT_PRESETS[1];
  return MOBILE_FONT_PRESETS.find((p) => p.id === id) ?? MOBILE_FONT_PRESETS[1];
}

export function loadSavedMobileFontId(): MobileFontId {
  if (typeof window === 'undefined') return 'fintech';
  try {
    const raw = window.localStorage.getItem(MOBILE_FONT_STORAGE_KEY);
    if (raw && MOBILE_FONT_PRESETS.some((p) => p.id === raw)) {
      return raw as MobileFontId;
    }
  } catch {
    // Ignore storage read errors in sandboxed/private WebViews
  }
  return 'fintech';
}

export function saveMobileFontId(id: MobileFontId): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(MOBILE_FONT_STORAGE_KEY, id);
  } catch {
    // Ignore storage write errors
  }
}
