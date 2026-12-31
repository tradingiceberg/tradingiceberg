import type { AppThemeId } from '../types/market';

export interface ThemeSurfacePalette {
  isLight: boolean;
  canvas: string;
  panel: string;
  surface: string;
  inputBg: string;
  border: string;
  borderStrong: string;
  textPrimary: string;
  textBright: string;
  textSecondary: string;
  textMuted: string;
  accent: string;
  accentSoft: string;
  popupBg: string;
  footerBg: string;
  pillBg: string;
  pillHover: string;
  userBubble: string;
  codeBg: string;
  backdropBg: string;
}

export const DEFAULT_THEME_CANVAS_HEXES = new Set([
  '#0b1326',
  '#090c12',
  '#131722',
  '#05070c',
  '#000000',
  '#060917',
  '#ffffff',
]);

export function getThemeSurfaces(theme: AppThemeId | string | null | undefined): ThemeSurfacePalette {
  switch (theme) {
    case 'light':
      return {
        isLight: true,
        canvas: '#FFFFFF',
        panel: '#FFFFFF',
        surface: '#F8F9FD',
        inputBg: '#FFFFFF',
        border: '#EBEBEB',
        borderStrong: '#D6D6D6',
        textPrimary: '#0F0F0F',
        textBright: '#000000',
        textSecondary: '#475569',
        textMuted: '#787B86',
        accent: '#2962FF',
        accentSoft: '#E3EFFD',
        popupBg: '#FFFFFF',
        footerBg: '#F8FAFC',
        pillBg: '#F1F5F9',
        pillHover: '#E2E8F0',
        userBubble: '#F1F5F9',
        codeBg: '#0F172A',
        backdropBg: 'rgba(15, 23, 42, 0.42)',
      };
    case 'midnight':
      return {
        isLight: false,
        canvas: '#05070C',
        panel: '#080B11',
        surface: '#101520',
        inputBg: '#05070C',
        border: '#171D2B',
        borderStrong: '#242D40',
        textPrimary: '#B6C0D2',
        textBright: '#E5EBF5',
        textSecondary: '#7A869E',
        textMuted: '#556075',
        accent: '#2962FF',
        accentSoft: 'rgba(41, 98, 255, 0.22)',
        popupBg: 'linear-gradient(180deg, #101520 0%, #05070C 100%)',
        footerBg: 'rgba(5, 7, 12, 0.72)',
        pillBg: 'rgba(148, 163, 184, 0.08)',
        pillHover: 'rgba(148, 163, 184, 0.14)',
        userBubble: '#101520',
        codeBg: '#030508',
        backdropBg: 'rgba(2, 4, 10, 0.78)',
      };
    case 'black':
      return {
        isLight: false,
        canvas: '#000000',
        panel: '#000000',
        surface: '#0F0F0F',
        inputBg: '#050505',
        border: '#1F1F1F',
        borderStrong: '#2E2E2E',
        textPrimary: '#D1D4DC',
        textBright: '#FFFFFF',
        textSecondary: '#9598A1',
        textMuted: '#686B73',
        accent: '#2962FF',
        accentSoft: 'rgba(41, 98, 255, 0.22)',
        popupBg: 'linear-gradient(180deg, #0D0D0D 0%, #000000 100%)',
        footerBg: '#050505',
        pillBg: 'rgba(255, 255, 255, 0.07)',
        pillHover: 'rgba(255, 255, 255, 0.12)',
        userBubble: '#121212',
        codeBg: '#050505',
        backdropBg: 'rgba(0, 0, 0, 0.82)',
      };
    case 'nebula':
      return {
        isLight: false,
        canvas: '#060917',
        panel: '#090D1F',
        surface: '#10162E',
        inputBg: '#060917',
        border: '#1B2342',
        borderStrong: '#28335C',
        textPrimary: '#BAC5E2',
        textBright: '#E5ECFF',
        textSecondary: '#7C89AC',
        textMuted: '#525E80',
        accent: '#7C5CFF',
        accentSoft: 'rgba(124, 92, 255, 0.24)',
        popupBg: 'linear-gradient(180deg, #10162E 0%, #060917 100%)',
        footerBg: 'rgba(6, 9, 23, 0.72)',
        pillBg: 'rgba(124, 92, 255, 0.12)',
        pillHover: 'rgba(124, 92, 255, 0.22)',
        userBubble: '#10162E',
        codeBg: '#040611',
        backdropBg: 'rgba(3, 5, 16, 0.78)',
      };
    case 'dark':
    default:
      return {
        isLight: false,
        canvas: '#0B1326',
        panel: '#0E1830',
        surface: '#132142',
        inputBg: '#091020',
        border: '#1D2F5C',
        borderStrong: '#2A427D',
        textPrimary: '#DCE6FA',
        textBright: '#FFFFFF',
        textSecondary: '#8FA6D4',
        textMuted: '#637AA8',
        accent: '#2962FF',
        accentSoft: 'rgba(41, 98, 255, 0.24)',
        popupBg: 'linear-gradient(180deg, #132142 0%, #0B1326 100%)',
        footerBg: 'rgba(7, 13, 28, 0.65)',
        pillBg: 'rgba(148, 163, 184, 0.1)',
        pillHover: 'rgba(148, 163, 184, 0.16)',
        userBubble: '#132142',
        codeBg: '#060B18',
        backdropBg: 'rgba(2, 6, 18, 0.76)',
      };
  }
}
