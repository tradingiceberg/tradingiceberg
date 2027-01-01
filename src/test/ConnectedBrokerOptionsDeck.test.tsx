import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MobileOptionChainScreen, clearMobileOptionChainCache } from '../mobile/MobileOptionChainScreen';
import { OptionChainModal } from '../components/options/OptionChainModal';
import {
  setCatalogByoEnforcementForTests,
  setDesktopBrokerAuthSnapshot,
} from '../services/byoFeedPolicy';
import { useAppStore } from '../store/useAppStore';

const OBSIDIAN_PALETTE = {
  bg: '#0A0E17',
  surface: '#111827',
  surfaceAlt: '#1E293B',
  inputBg: '#0F172A',
  border: '#1F2937',
  borderStrong: '#334155',
  text: '#E2E8F0',
  textStrong: '#F8FAFC',
  muted: '#94A3B8',
  accent: '#2962FF',
  accentSoft: 'rgba(41,98,255,0.2)',
  accentText: '#60A5FA',
  green: '#10B981',
  red: '#F23645',
  legendBg: 'rgba(10,14,23,0.9)',
  canvasBg: '#0A0E17',
  gridColor: '#1E293B',
  crosshair: '#64748B',
};

describe('Concept 2 Thumb-First Options Deck & Strict Connected-Broker Filtering (All 3 Platforms)', () => {
  afterEach(() => {
    cleanup();
    clearMobileOptionChainCache();
    vi.restoreAllMocks();
    setCatalogByoEnforcementForTests(null);
    setDesktopBrokerAuthSnapshot({
      fyers: false,
      coindcx: false,
      binance: false,
      mt5Local: false,
      exnessGateway: false,
    });
    useAppStore.setState({ isOptionChainOpen: false });
  });

  it('Android: shows ONLY CoinDCX provider & CoinDCX scripts when only CoinDCX is connected, in Concept 2 Thumb-First layout', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: false, strikes: [] }), { status: 200 }),
    );

    render(
      <MobileOptionChainScreen
        palette={OBSIDIAN_PALETTE}
        workerBaseUrl="https://api.tradingiceberg.com"
        isOnline={true}
        hapticsEnabled={false}
        authorizedProviders={['COINDCX']}
        onOpenUnderlyingChart={vi.fn()}
      />,
    );

    expect(screen.getByTestId('mobile-options-top-bar')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-options-thumb-dock')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-options-pane-bar')).toBeInTheDocument();

    // Only CoinDCX provider & scripts shown — ZERO NSE provider or NIFTY/BANKNIFTY scripts
    expect(screen.getByTestId('mobile-options-provider-COINDCX')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-options-provider-NSE')).not.toBeInTheDocument();
    expect(screen.getByTestId('mobile-options-underlying-BTC')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-options-underlying-ETH')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-options-underlying-NIFTY')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-options-underlying-BANKNIFTY')).not.toBeInTheDocument();

    // Thumb dock Calls / Both / Puts switcher works cleanly
    fireEvent.click(screen.getByTestId('mobile-options-pane-calls'));
    expect(screen.getByTestId('mobile-options-showing-calls')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-options-pane-puts'));
    expect(screen.getByTestId('mobile-options-showing-puts')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-options-pane-center'));
    expect(screen.getByTestId('mobile-options-view-oi')).toBeInTheDocument();
  });

  it('Android: renders Connect Broker empty state & fires zero network fetches when 0 brokers connected', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const onOpenBrokerHub = vi.fn();

    render(
      <MobileOptionChainScreen
        palette={OBSIDIAN_PALETTE}
        workerBaseUrl="https://api.tradingiceberg.com"
        isOnline={true}
        hapticsEnabled={false}
        authorizedProviders={[]}
        onOpenBrokerHub={onOpenBrokerHub}
        onOpenUnderlyingChart={vi.fn()}
      />,
    );

    expect(screen.getByTestId('mobile-options-no-broker-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-options-provider-COINDCX')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-options-provider-NSE')).not.toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('mobile-options-connect-broker-btn'));
    expect(onOpenBrokerHub).toHaveBeenCalledTimes(1);
  });

  it('Android: stops network fetches and switches to empty state immediately when last options broker disconnects', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: false }), { status: 503 }),
    );
    const { rerender } = render(
      <MobileOptionChainScreen
        palette={OBSIDIAN_PALETTE}
        workerBaseUrl="https://api.tradingiceberg.com"
        isOnline={true}
        hapticsEnabled={false}
        authorizedProviders={['COINDCX']}
        onOpenBrokerHub={vi.fn()}
        onOpenUnderlyingChart={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('mobile-options-provider-COINDCX')).toBeInTheDocument();
    });
    const callsBeforeDisconnect = fetchSpy.mock.calls.length;

    rerender(
      <MobileOptionChainScreen
        palette={OBSIDIAN_PALETTE}
        workerBaseUrl="https://api.tradingiceberg.com"
        isOnline={true}
        hapticsEnabled={false}
        authorizedProviders={[]}
        onOpenBrokerHub={vi.fn()}
        onOpenUnderlyingChart={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('mobile-options-no-broker-empty')).toBeInTheDocument();
    });
    expect(fetchSpy.mock.calls.length).toBe(callsBeforeDisconnect);
  });

  it('Desktop & Web OptionChainModal: shows ONLY CoinDCX when only CoinDCX is connected', async () => {
    setCatalogByoEnforcementForTests('enforced');
    setDesktopBrokerAuthSnapshot({
      coindcx: true,
      fyers: false,
      binance: false,
      mt5Local: false,
      exnessGateway: false,
    });
    useAppStore.setState({
      isOptionChainOpen: true,
      optionChainProvider: 'NSE',
      optionChainUnderlying: 'NIFTY',
    });

    render(<OptionChainModal embedded={true} />);

    await waitFor(() => {
      expect(screen.getByTestId('opt-provider-coindcx')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('opt-provider-nse')).not.toBeInTheDocument();
  });

  it('Desktop & Web OptionChainModal: shows Connect Broker empty state when 0 brokers connected', async () => {
    setCatalogByoEnforcementForTests('enforced');
    setDesktopBrokerAuthSnapshot({
      coindcx: false,
      fyers: false,
      binance: false,
      mt5Local: false,
      exnessGateway: false,
    });
    useAppStore.setState({
      isOptionChainOpen: true,
      optionChainProvider: 'COINDCX',
      optionChainUnderlying: 'BTC',
    });

    render(<OptionChainModal embedded={true} />);

    await waitFor(() => {
      expect(screen.getByTestId('opt-no-broker-empty')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('opt-provider-coindcx')).not.toBeInTheDocument();
    expect(screen.queryByTestId('opt-provider-nse')).not.toBeInTheDocument();
  });
});
