import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  LIVE_BROKER_EXECUTION_ENABLED,
  LIVE_EXECUTION_COMING_SOON_BADGE,
  isLiveBrokerExecutionEnabled,
  setLiveBrokerExecutionOverrideForTests,
} from '../config/featureFlags';
import {
  brokerPurposeAllowsData,
  brokerPurposeAllowsTrading,
  getSavedBrokerPurpose,
} from '../services/trading/brokerConnectionPurpose';
import { useAppStore } from '../store/useAppStore';
import { LiveTradingDesk } from '../components/layout/LiveTradingDesk';
import { MobileMenuScreen, type MobilePalette } from '../mobile/MobileScreens';

const TEST_PALETTE: MobilePalette = {
  bg: '#090D16',
  surface: '#111827',
  surfaceAlt: '#162033',
  inputBg: '#0D1422',
  border: 'rgba(148,163,184,0.16)',
  borderStrong: 'rgba(148,163,184,0.28)',
  text: '#CBD5E1',
  textStrong: '#F8FAFC',
  muted: '#94A3B8',
  accent: '#2962FF',
  accentSoft: 'rgba(41,98,255,0.16)',
  accentText: '#60A5FA',
  green: '#10B981',
  red: '#EF4444',
  legendBg: 'rgba(11,19,38,0.9)',
};

afterEach(() => {
  setLiveBrokerExecutionOverrideForTests(null);
  useAppStore.setState({ connectedTradingAccount: 'PAPER', bottomTradingMode: 'paper', isLiveChartOrderArmed: false });
});

describe('Central Live Broker Execution Coming-Soon Gate (Option 1)', () => {
  it('defaults LIVE_BROKER_EXECUTION_ENABLED to false and forces brokers into read-only data mode', () => {
    expect(LIVE_BROKER_EXECUTION_ENABLED).toBe(false);
    expect(isLiveBrokerExecutionEnabled()).toBe(false);
    expect(brokerPurposeAllowsTrading('both')).toBe(false);
    expect(brokerPurposeAllowsTrading('trading')).toBe(false);
    expect(brokerPurposeAllowsData('data')).toBe(true);
    expect(getSavedBrokerPurpose('fyers', 'both')).toBe('data');
  });

  it('blocks live execution order routing while keeping Paper Trading orders working', () => {
    useAppStore.setState({ connectedTradingAccount: 'FYERS' });
    const blocked = useAppStore.getState().placeChartRoutedOrder({
      symbol: 'BTCUSDT',
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      qty: 1,
      price: 90000,
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.routedTo).toBe('BLOCKED');
    expect((blocked.message || '').toLowerCase()).toContain('coming soon');

    useAppStore.getState().connectTradingAccount('COINDCX');
    expect(useAppStore.getState().connectedTradingAccount).toBe('NONE');
    expect(useAppStore.getState().bottomTradingMode).toBe('live');
    expect(useAppStore.getState().isLiveChartOrderArmed).toBe(false);

    useAppStore.getState().connectTradingAccount('PAPER');
    expect(useAppStore.getState().connectedTradingAccount).toBe('PAPER');
    const paperOrder = useAppStore.getState().placeChartRoutedOrder({
      symbol: 'BTCUSDT',
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      qty: 0.01,
      price: 90000,
      entryReferencePrice: 90000,
    });
    expect(paperOrder.routedTo).toBe('PAPER');
  });

  it('renders Coming Soon card in LiveTradingDesk with Paper & Live Data CTAs', () => {
    render(
      <LiveTradingDesk
        currentPrice={94000}
        selectedSymbol="BTCUSDT"
        selectedInstrumentId="BINANCE_SPOT:BTCUSDT"
        currency="USD"
        colors={{
          bg: '#090D16',
          headerBg: '#111827',
          border: '#1E293B',
          borderSubtle: '#1E293B',
          text: '#F8FAFC',
          textMuted: '#94A3B8',
          textSecondary: '#CBD5E1',
          inputBg: '#0D1422',
          inputBorder: '#334155',
          cardBg: '#111827',
        }}
      />,
    );

    const card = screen.getByTestId('live-execution-coming-soon-card');
    expect(card).toBeInTheDocument();
    expect(card.textContent).toContain(LIVE_EXECUTION_COMING_SOON_BADGE);
    fireEvent.click(screen.getByTestId('coming-soon-switch-paper-btn'));
    expect(useAppStore.getState().connectedTradingAccount).toBe('PAPER');
    expect(useAppStore.getState().bottomTradingMode).toBe('paper');
  });

  it('shows Coming Soon card in MobileMenuScreen while keeping NSE Live Data active', () => {
    render(
      <MobileMenuScreen
        palette={TEST_PALETTE}
        cloudState={{
          serverUrl: 'https://api.example.com',
          user: { id: 'u1', email: 'trader@example.com', displayName: 'Trader' },
          token: null,
          deviceId: 'dev_1',
          autoSyncEnabled: true,
          lastSyncedAtMs: Date.now(),
          syncing: false,
          lastSyncError: null,
          tombstones: {},
        }}
        theme="dark"
        onChangeTheme={vi.fn()}
        hapticsEnabled={true}
        onToggleHaptics={vi.fn()}
        drawingsCount={1}
        indicatorsCount={1}
        alertsCount={0}
        favoritesCount={2}
        allowCoinDcxRealTrading={true}
        onOpenCoinDcxConnect={vi.fn()}
        onSignOut={vi.fn()}
      />,
    );

    expect(screen.getByTestId('mobile-menu-indian-brokers')).toBeInTheDocument();
    const soonCard = screen.getByTestId('mobile-menu-live-trading-coming-soon');
    expect(soonCard).toBeInTheDocument();
    expect(soonCard.textContent).toContain(LIVE_EXECUTION_COMING_SOON_BADGE);
    expect(screen.queryByTestId('mobile-menu-coindcx-live-btn')).not.toBeInTheDocument();
  });

  it('cleanly re-enables live execution helpers when flag override is true', () => {
    setLiveBrokerExecutionOverrideForTests(true);
    expect(isLiveBrokerExecutionEnabled()).toBe(true);
    expect(brokerPurposeAllowsTrading('both')).toBe(true);
    expect(brokerPurposeAllowsTrading('trading')).toBe(true);
  });
});
