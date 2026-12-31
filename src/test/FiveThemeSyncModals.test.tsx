import { describe, it, expect, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { getThemeSurfaces } from '../utils/themeSurfaces';
import { useAppStore } from '../store/useAppStore';
import { LicenseManagerModal } from '../components/settings/LicenseManagerModal';
import { AiAssistantModal } from '../components/ai/AiAssistantModal';

afterEach(() => {
  useAppStore.getState().closeLicenseModal();
  useAppStore.setState({ appTheme: 'dark' });
});

describe('5-Theme Surface Sync across AI Dock & Modals', () => {
  it('returns distinct theme-accurate canvas/panel/accent palettes for all 5 themes', () => {
    expect(getThemeSurfaces('dark').canvas).toBe('#0B1326');
    expect(getThemeSurfaces('midnight').canvas).toBe('#05070C');
    expect(getThemeSurfaces('black').canvas).toBe('#000000');
    expect(getThemeSurfaces('nebula').canvas).toBe('#060917');
    expect(getThemeSurfaces('nebula').accent).toBe('#7C5CFF');
    expect(getThemeSurfaces('light').canvas).toBe('#FFFFFF');
  });

  it('updates LicenseManagerModal Upgrade Paywall popup background across black, midnight, nebula, dark, and light', () => {
    const cases: Array<{ theme: 'black' | 'midnight' | 'nebula' | 'dark' | 'light'; expectedToken: string }> = [
      { theme: 'black', expectedToken: 'rgb(0, 0, 0)' },
      { theme: 'midnight', expectedToken: 'rgb(5, 7, 12)' },
      { theme: 'nebula', expectedToken: 'rgb(6, 9, 23)' },
      { theme: 'dark', expectedToken: 'rgb(11, 19, 38)' },
      { theme: 'light', expectedToken: 'rgb(255, 255, 255)' },
    ];

    for (const c of cases) {
      useAppStore.setState({ appTheme: c.theme });
      useAppStore.getState().openLicenseModal('liquidityRadar');
      const { unmount } = render(<LicenseManagerModal />);
      const popup = screen.getByTestId('tradingview-upgrade-popup');
      expect(popup.getAttribute('data-theme')).toBe(c.theme);
      const styleAttr = (popup.getAttribute('style') || '').toLowerCase();
      expect(
        styleAttr.includes(c.expectedToken) || styleAttr.includes(getThemeSurfaces(c.theme).canvas.toLowerCase()),
      ).toBe(true);
      expect(styleAttr).not.toContain('rgb(19, 27, 46)');
      expect(styleAttr).not.toContain('#131b2e');
      unmount();
    }
  });

  it('switches AiAssistantModal background to Pure Black even when chartSettings.backgroundColor is default sapphire-navy', () => {
    useAppStore.setState({
      appTheme: 'black',
      chartSettings: {
        ...useAppStore.getState().chartSettings,
        backgroundColor: '#0b1326',
      },
    });
    const { unmount } = render(<AiAssistantModal embedded />);
    const panel = screen.getByTestId('ai-assistant-modal');
    expect(panel.getAttribute('data-theme')).toBe('black');
    expect(panel.style.backgroundColor).toBe('rgb(0, 0, 0)');
    unmount();

    useAppStore.setState({ appTheme: 'nebula' });
    render(<AiAssistantModal embedded />);
    const nebulaPanel = screen.getByTestId('ai-assistant-modal');
    expect(nebulaPanel.getAttribute('data-theme')).toBe('nebula');
    expect(nebulaPanel.style.backgroundColor).toBe('rgb(6, 9, 23)');
  });
});
