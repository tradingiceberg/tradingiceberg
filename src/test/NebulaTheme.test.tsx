import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  TRADINGVIEW_BLACK_THEME,
  TRADINGVIEW_DARK_THEME,
  TRADINGVIEW_LIGHT_THEME,
  TRADINGVIEW_MIDNIGHT_THEME,
  TRADINGVIEW_NEBULA_THEME,
  resolveEffectiveThemeCandleColors,
} from '../chart-engine';
import { sanitizeUserWorkspacePreferences } from '../store/sanitizers';
import { syncMobileStatusBarTheme } from '../mobile/mobileNativeBridge';
import { UserProfileMenu } from '../components/layout/UserProfileMenu';
import { useAppStore } from '../store/useAppStore';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine/chart-settings';

describe('Nebula Theme (Deep Cosmic Indigo + Mint-Teal / Electric-Violet Candles)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({ appTheme: 'dark' });
  });

  it('auto-applies Mint-Teal bullish, Electric-Violet bearish, and Coral-Rose price pill on Nebula when candle colors are default', () => {
    const nebulaColors = resolveEffectiveThemeCandleColors(DEFAULT_CHART_SETTINGS, 'nebula');
    expect(nebulaColors.bullishColor).toBe('#36D6B8');
    expect(nebulaColors.bullishWickColor).toBe('#4AE5C7');
    expect(nebulaColors.bearishColor).toBe('#7C5CFF');
    expect(nebulaColors.bearishWickColor).toBe('#9075FF');
    expect(nebulaColors.pricePillColor).toBe('#F87185');
    expect(nebulaColors.pricePillTextColor).toBe('#0B0F1E');

    // Dark & Midnight apply exact TradingView crisp candles (#089981 / #F23645) with full-brightness matching borders & wicks
    const darkColors = resolveEffectiveThemeCandleColors(DEFAULT_CHART_SETTINGS, 'dark');
    expect(darkColors.bullishColor).toBe('#089981');
    expect(darkColors.bullishBorderColor).toBe('#089981');
    expect(darkColors.bullishWickColor).toBe('#089981');
    expect(darkColors.bearishColor).toBe('#F23645');
    expect(darkColors.bearishBorderColor).toBe('#F23645');
    expect(darkColors.bearishWickColor).toBe('#F23645');
    expect(darkColors.bullishColor).toBe(TRADINGVIEW_DARK_THEME.bullishColor);
    expect(darkColors.bearishColor).toBe(TRADINGVIEW_DARK_THEME.bearishColor);
    expect(darkColors.pricePillColor).toBeNull();

    const midnightColors = resolveEffectiveThemeCandleColors(DEFAULT_CHART_SETTINGS, 'midnight');
    expect(midnightColors.bullishColor).toBe('#089981');
    expect(midnightColors.bullishBorderColor).toBe('#089981');
    expect(midnightColors.bullishWickColor).toBe('#089981');
    expect(midnightColors.bearishColor).toBe('#F23645');
    expect(midnightColors.bearishBorderColor).toBe('#F23645');
    expect(midnightColors.bearishWickColor).toBe('#F23645');

    const blackColors = resolveEffectiveThemeCandleColors(DEFAULT_CHART_SETTINGS, 'black');
    expect(blackColors.bullishColor).toBe('#089981');
    expect(blackColors.bullishBorderColor).toBe('#089981');
    expect(blackColors.bullishWickColor).toBe('#089981');
    expect(blackColors.bearishColor).toBe('#F23645');
    expect(blackColors.bearishBorderColor).toBe('#F23645');
    expect(blackColors.bearishWickColor).toBe('#F23645');
    expect(blackColors.pricePillColor).toBeNull();

    // Light theme applies HD high-contrast TradingView Light palette (rich bodies + deeper crisp borders & wicks)
    const lightColors = resolveEffectiveThemeCandleColors(DEFAULT_CHART_SETTINGS, 'light');
    expect(lightColors.bullishColor).toBe(TRADINGVIEW_LIGHT_THEME.bullishColor);
    expect(lightColors.bearishColor).toBe(TRADINGVIEW_LIGHT_THEME.bearishColor);
    expect(lightColors.bullishBorderColor).toBe(TRADINGVIEW_LIGHT_THEME.bullishBorderColor);
    expect(lightColors.bearishBorderColor).toBe(TRADINGVIEW_LIGHT_THEME.bearishBorderColor);
    expect(lightColors.bullishWickColor).toBe(TRADINGVIEW_LIGHT_THEME.bullishWickColor);
    expect(lightColors.bearishWickColor).toBe(TRADINGVIEW_LIGHT_THEME.bearishWickColor);
    expect(lightColors.pricePillColor).toBeNull();
  });

  it('respects user custom candle and wick colors across Dark, Light and Nebula themes', () => {
    const customSettings = {
      ...DEFAULT_CHART_SETTINGS,
      bullishColor: '#FACC15',
      bearishColor: '#EC4899',
      bullishWickColor: '#38BDF8',
      bearishWickColor: '#FB923C',
    };
    for (const theme of ['dark', 'midnight', 'black', 'light', 'nebula'] as const) {
      const resolved = resolveEffectiveThemeCandleColors(customSettings, theme);
      expect(resolved.bullishColor).toBe('#FACC15');
      expect(resolved.bearishColor).toBe('#EC4899');
      expect(resolved.bullishWickColor).toBe('#38BDF8');
      expect(resolved.bearishWickColor).toBe('#FB923C');
      expect(resolved.pricePillColor).toBeNull();
    }
  });

  it('preserves nebula theme through workspace preference sanitization and mobile status bar sync', () => {
    const prefs = sanitizeUserWorkspacePreferences({ theme: 'nebula' });
    expect(prefs.theme).toBe('nebula');

    const blackPrefs = sanitizeUserWorkspacePreferences({ theme: 'black' });
    expect(blackPrefs.theme).toBe('black');

    syncMobileStatusBarTheme('black');
    expect(document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content).toBe('#000000');

    syncMobileStatusBarTheme('midnight');
    expect(document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content).toBe('#05070C');

    syncMobileStatusBarTheme('nebula');
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    expect(meta?.content).toBe('#060917');
  });

  it('exposes only Dark Theme (all-black), White Theme, and Midnight inside Workspace Theme menu', async () => {
    render(<UserProfileMenu />);
    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    expect(screen.queryByTestId('menu-dark-theme-toggle')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('profile-sub-theme'));

    const blackBtn = await screen.findByTestId('theme-option-black');
    expect(blackBtn).toHaveTextContent('Dark Theme');

    const lightBtn = await screen.findByTestId('theme-option-light');
    expect(lightBtn).toHaveTextContent('White Theme');

    const midnightBtn = await screen.findByTestId('theme-option-midnight');
    expect(midnightBtn).toHaveTextContent('Midnight');

    expect(screen.queryByTestId('theme-option-dark')).not.toBeInTheDocument();
    expect(screen.queryByTestId('theme-option-nebula')).not.toBeInTheDocument();

    fireEvent.click(blackBtn);
    expect(useAppStore.getState().appTheme).toBe('black');

    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    fireEvent.click(screen.getByTestId('profile-sub-theme'));
    fireEvent.click(await screen.findByTestId('theme-option-midnight'));
    expect(useAppStore.getState().appTheme).toBe('midnight');
  });

  it('defines Nebula CSS custom properties and chart canvas palette in tokens.css & globals.css', () => {
    const tokensCss = fs.readFileSync(path.resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');
    const globalsCss = fs.readFileSync(path.resolve(process.cwd(), 'src/styles/globals.css'), 'utf8');
    expect(tokensCss).toContain(".app-shell[data-theme='nebula']");
    expect(tokensCss).toContain('--bg-canvas: #060917');
    expect(tokensCss).toContain('--color-bullish: #36d6b8');
    expect(tokensCss).toContain('--color-bearish: #7c5cff');
    expect(globalsCss).toContain(".app-shell[data-theme='nebula']");
    expect(tokensCss).toContain(".app-shell[data-theme='black']");
    expect(tokensCss).toContain('--bg-canvas: #000000');
    expect(globalsCss).toContain(".app-shell[data-theme='black']");
    expect(TRADINGVIEW_MIDNIGHT_THEME.backgroundColor).toBe('#05070C');
    expect(TRADINGVIEW_BLACK_THEME.backgroundColor).toBe('#000000');
    expect(TRADINGVIEW_NEBULA_THEME.backgroundColor).toBe('#060917');
  });
});
