import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { getCategoryTabsForExchange } from '../utils/instrument-discovery';
import {
  getAuthorizedExchangePills,
  setCatalogByoEnforcementForTests,
  setDesktopBrokerAuthSnapshot,
} from '../services/byoFeedPolicy';
import { MobileWatchlistScreen } from '../mobile/MobileScreens';
import { getMobileFontPreset, loadSavedMobileFontId } from '../mobile/mobileFontPresets';
import type { MobileSymbolEntry } from '../mobile/mobileMarketFeed';
import type { UserWatchlistCollection } from '../types/market';

const TEST_PALETTE = {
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

const COINDCX_SYMBOLS: MobileSymbolEntry[] = [
  {
    id: 'COINDCX_SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether Spot',
    provider: 'COINDCX_SPOT',
    productType: 'SPOT',
    category: 'CRYPTO',
    pricePrecision: 2,
    pipSize: 0.01,
  },
  {
    id: 'COINDCX_FUTURES:B-BTC_USDT',
    symbol: 'B-BTC_USDT',
    displayName: 'Bitcoin Perpetual',
    provider: 'COINDCX_FUTURES',
    productType: 'FUTURES',
    category: 'CRYPTO',
    pricePrecision: 2,
    pipSize: 0.01,
  },
  {
    id: 'COINDCX_OPTIONS:BTC-95000-C',
    symbol: 'BTC-95000-C',
    displayName: 'BTC 95000 Call Option',
    provider: 'COINDCX_FUTURES',
    productType: 'OPTIONS',
    category: 'CRYPTO',
    pricePrecision: 2,
    pipSize: 0.01,
  },
];

describe('Strict Connected-Broker Search, Sub-Tabs, Watchlist Concept 3 & 3-Platform Sync', () => {
  afterEach(() => {
    cleanup();
    setCatalogByoEnforcementForTests(null);
    setDesktopBrokerAuthSnapshot({
      fyers: false,
      coindcx: false,
      binance: false,
      mt5Local: false,
      exnessGateway: false,
    });
    try {
      window.localStorage?.clear?.();
    } catch {
      // ignore in headless node
    }
  });

  it('defaults mobile typography to Swiss DIN Pro (din) when no saved preference exists', () => {
    expect(loadSavedMobileFontId()).toBe('din');
    expect(getMobileFontPreset(undefined).id).toBe('din');
    expect(getMobileFontPreset(undefined).name).toBe('Swiss DIN Pro');
  });

  it('exposes All | Spot | Futures | Options sub-tabs for both CoinDCX and Binance on Desktop & Web', () => {
    expect(getCategoryTabsForExchange('COINDCX').map((t) => t.id)).toEqual([
      'ALL',
      'SPOT',
      'FUTURES',
      'OPTIONS',
    ]);
    expect(getCategoryTabsForExchange('BINANCE').map((t) => t.id)).toEqual([
      'ALL',
      'SPOT',
      'FUTURES',
      'OPTIONS',
    ]);
  });

  it('shows ONLY CoinDCX (zero unconnected brokers) when only CoinDCX is connected', () => {
    setCatalogByoEnforcementForTests('enforced');
    setDesktopBrokerAuthSnapshot({
      coindcx: true,
      fyers: false,
      binance: false,
      mt5Local: false,
      exnessGateway: false,
    });

    const pills = getAuthorizedExchangePills();
    expect(pills.map((p) => p.id)).toEqual(['COINDCX']);

    render(
      <MobileWatchlistScreen
        palette={TEST_PALETTE}
        symbols={COINDCX_SYMBOLS}
        activeInstrumentId="COINDCX_SPOT:BTCUSDT"
        quotes={{
          'COINDCX_SPOT:BTCUSDT': { price: 94270, changePct: 1.45, low: 92800, high: 95100, open: 92950 },
        }}
        favorites={['COINDCX_SPOT:BTCUSDT']}
        connectedBrokerTabs={pills.map((p) => ({ id: p.id as 'COINDCX', label: p.label }))}
        noBrokerConnected={false}
        onToggleFavorite={vi.fn()}
        onSelectSymbol={vi.fn()}
        onRefreshQuotes={vi.fn()}
      />,
    );

    // Flagship Obsidian Matte Watchlist structural regions
    expect(screen.getByTestId('mobile-wl-collection-bar')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-wl-broker-strip')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-wl-add-btn')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-wl-more-btn')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-wl-info-COINDCX_SPOT:BTCUSDT')).toBeInTheDocument();

    // Only Saved + CoinDCX tabs shown — zero Binance, Forex, NSE, or Metals tabs
    expect(screen.getByTestId('mobile-wl-cat-FAV')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-wl-cat-COINDCX')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-wl-cat-BINANCE')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-wl-cat-FOREX')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-wl-cat-INDIAN')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-wl-cat-METALS')).not.toBeInTheDocument();

    // Sub-tabs: All | Spot | Futures | Options
    expect(screen.getByTestId('mobile-wl-segment-ALL')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-wl-segment-SPOT')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-wl-segment-FUTURES')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-wl-segment-OPTIONS')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('mobile-wl-segment-OPTIONS'));
    expect(screen.getByTestId('mobile-wl-row-COINDCX_OPTIONS:BTC-95000-C')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-wl-row-COINDCX_SPOT:BTCUSDT')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-wl-row-COINDCX_FUTURES:B-BTC_USDT')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('mobile-wl-segment-FUTURES'));
    expect(screen.getByTestId('mobile-wl-row-COINDCX_FUTURES:B-BTC_USDT')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-wl-row-COINDCX_OPTIONS:BTC-95000-C')).not.toBeInTheDocument();
  });

  it('hides all unconnected broker tabs and shows Connect Broker empty state when 0 brokers connected', () => {
    const onOpenBrokerHub = vi.fn();
    render(
      <MobileWatchlistScreen
        palette={TEST_PALETTE}
        symbols={[]}
        activeInstrumentId=""
        quotes={{}}
        favorites={[]}
        connectedBrokerTabs={[]}
        noBrokerConnected={true}
        onOpenBrokerHub={onOpenBrokerHub}
        onToggleFavorite={vi.fn()}
        onSelectSymbol={vi.fn()}
        onRefreshQuotes={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('mobile-wl-cat-COINDCX')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-wl-cat-BINANCE')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-wl-cat-FOREX')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-wl-cat-INDIAN')).not.toBeInTheDocument();
    expect(screen.getByTestId('mobile-wl-no-broker-empty')).toBeInTheDocument();
  });

  it('shows Metals symbols (XAUUSD) under Forex -> Metals sub-tab', () => {
    const fxSymbols = [
      {
        id: 'EXNESS:EURUSD',
        symbol: 'EURUSD',
        displayName: 'EUR / USD',
        provider: 'EXNESS_API' as const,
        productType: 'FOREX' as const,
        category: 'FOREX' as const,
        pricePrecision: 5,
        pipSize: 0.0001,
      },
      {
        id: 'EXNESS:XAUUSD',
        symbol: 'XAUUSD',
        displayName: 'Gold / USD',
        provider: 'EXNESS_API' as const,
        productType: 'FOREX' as const,
        category: 'METALS' as const,
        pricePrecision: 2,
        pipSize: 0.01,
      },
    ];
    render(
      <MobileWatchlistScreen
        palette={TEST_PALETTE}
        symbols={fxSymbols}
        activeInstrumentId="EXNESS:EURUSD"
        quotes={{}}
        favorites={[]}
        connectedBrokerTabs={[{ id: 'FOREX', label: 'Forex' }]}
        noBrokerConnected={false}
        onToggleFavorite={vi.fn()}
        onSelectSymbol={vi.fn()}
        onRefreshQuotes={vi.fn()}
      />,
    );

    expect(screen.getByTestId('mobile-wl-row-EXNESS:XAUUSD')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-wl-segment-METALS'));
    expect(screen.getByTestId('mobile-wl-row-EXNESS:XAUUSD')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-wl-row-EXNESS:EURUSD')).not.toBeInTheDocument();
  });

  it('supports synced multi-watchlist switching, creating, and deleting collections on Android', () => {
    const onSelectWatchlist = vi.fn();
    const onCreateWatchlist = vi.fn();
    const onDeleteWatchlist = vi.fn();
    const lists: UserWatchlistCollection[] = [
      { id: 'default', name: 'Default Watchlist', symbols: ['COINDCX_SPOT:BTCUSDT'], updatedAtMs: 100 },
      { id: 'wl-scalp', name: 'Scalp Setups', symbols: ['FYERS:NSE:NIFTY50-INDEX'], updatedAtMs: 200 },
    ];

    render(
      <MobileWatchlistScreen
        palette={TEST_PALETTE}
        symbols={COINDCX_SYMBOLS}
        activeInstrumentId="COINDCX_SPOT:BTCUSDT"
        quotes={{}}
        favorites={['COINDCX_SPOT:BTCUSDT']}
        watchlists={lists}
        activeWatchlistId="default"
        onSelectWatchlist={onSelectWatchlist}
        onCreateWatchlist={onCreateWatchlist}
        onDeleteWatchlist={onDeleteWatchlist}
        connectedBrokerTabs={[{ id: 'COINDCX', label: 'CoinDCX' }]}
        onToggleFavorite={vi.fn()}
        onSelectSymbol={vi.fn()}
        onRefreshQuotes={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('mobile-wl-switcher-btn'));
    expect(screen.getByTestId('mobile-wl-switcher-menu')).toBeInTheDocument();

    // Delete custom watchlist
    fireEvent.click(screen.getByTestId('mobile-wl-delete-wl-scalp'));
    expect(onDeleteWatchlist).toHaveBeenCalledWith('wl-scalp');

    // Switch to custom watchlist
    fireEvent.click(screen.getByTestId('mobile-wl-select-wl-scalp'));
    expect(onSelectWatchlist).toHaveBeenCalledWith('wl-scalp');

    // Reopen and create new watchlist
    fireEvent.click(screen.getByTestId('mobile-wl-switcher-btn'));
    fireEvent.change(screen.getByTestId('mobile-wl-new-input'), { target: { value: 'Swing List' } });
    fireEvent.click(screen.getByTestId('mobile-wl-create-btn'));
    expect(onCreateWatchlist).toHaveBeenCalledWith('Swing List');
  });
});
