import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MobileTradeAlertsScreen } from '../mobile/MobileScreens';
import { createDefaultPaperWallets } from '../services/trading/DualPaperAccounts';
import type { MobileSymbolEntry } from '../mobile/mobileMarketFeed';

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

const ACTIVE_SYMBOL: MobileSymbolEntry = {
  id: 'COINDCX_SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  displayName: 'Bitcoin / Tether',
  provider: 'COINDCX_SPOT',
  productType: 'SPOT',
  category: 'CRYPTO',
  pricePrecision: 2,
  pipSize: 0.01,
};

describe('Concept 1 Prism Portfolio Card & Strict Paper-Only / Trading-Enabled Broker Rule', () => {
  afterEach(() => {
    cleanup();
  });

  it('Paper-Only mode hides all broker tabs & CoinDCX Live tab, shows unified positions & LIVE SOON badge', () => {
    render(
      <MobileTradeAlertsScreen
        palette={OBSIDIAN_PALETTE}
        activeSymbol={ACTIVE_SYMBOL}
        livePrice={94500}
        activePaperAccountId="exness_usd"
        onSelectPaperAccount={vi.fn()}
        paperWallets={createDefaultPaperWallets(100000, 1000000, 1)}
        paperEquity={100000}
        openUnrealizedPnl={250}
        positions={[
          {
            id: 'pos-btc',
            accountId: 'coindcx_usd',
            currency: 'USD',
            instrumentId: 'COINDCX_SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            side: 'LONG',
            qty: 0.1,
            entryPrice: 92000,
            openedAtMs: Date.now() - 60000,
            pricePrecision: 2,
          },
          {
            id: 'pos-nifty',
            accountId: 'nse_inr',
            currency: 'INR',
            instrumentId: 'FYERS:NSE:NIFTY50-INDEX',
            symbol: 'NIFTY50-INDEX',
            side: 'LONG',
            qty: 75,
            entryPrice: 24100,
            openedAtMs: Date.now() - 60000,
            pricePrecision: 2,
          },
        ]}
        pendingOrders={[
          {
            id: 'ord-eth',
            accountId: 'binance_usd',
            currency: 'USD',
            instrumentId: 'BINANCE_SPOT:ETHUSDT',
            symbol: 'ETHUSDT',
            side: 'LONG',
            orderType: 'BUY_LIMIT',
            limitPrice: 3300,
            qty: 1,
            createdAtMs: Date.now(),
            pricePrecision: 2,
          },
        ]}
        closedTrades={[
          {
            id: 'cl-1',
            accountId: 'exness_usd',
            currency: 'USD',
            instrumentId: 'EXNESS:XAUUSD',
            symbol: 'XAUUSD',
            side: 'LONG',
            qty: 1,
            entryPrice: 2620,
            exitPrice: 2640,
            pnl: 20,
            closedAtMs: Date.now(),
          },
        ]}
        quotes={{}}
        onClosePosition={vi.fn()}
        onCancelPendingOrder={vi.fn()}
        onResetPaperAccount={vi.fn()}
        onOpenChartSymbol={vi.fn()}
        alertsCount={2}
        renderAlertsBody={() => <div>Alerts Body</div>}
        allowCoinDcxRealTrading={false}
        visibleBrokerAccountIds={[]}
      />,
    );

    // Prism Portfolio Card & LIVE SOON badge visible
    expect(screen.getByTestId('mobile-paper-equity-card')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-paper-margin-bar')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-paper-blotter-tabs')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-trade-live-soon-badge')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-paper-currency-toggle')).toBeInTheDocument();

    // USD margin must NOT mix ₹18,07,500 NIFTY margin into the $100,000 USD wallet
    expect(screen.getByTestId('mobile-paper-margin-bar')).toHaveTextContent('$9,200.00');
    expect(screen.getByTestId('mobile-paper-margin-bar')).not.toHaveTextContent('1,816,700');

    // Switching to INR shows ONLY NIFTY ₹ margin cleanly (en-IN formatting)
    fireEvent.click(screen.getByTestId('mobile-paper-currency-INR'));
    expect(screen.getByTestId('mobile-paper-margin-bar')).toHaveTextContent('₹18,07,500.00');
    fireEvent.click(screen.getByTestId('mobile-paper-currency-USD'));

    // ZERO broker tabs & ZERO CoinDCX Live tab in Paper-Only mode
    expect(screen.queryByTestId('mobile-paper-account-switcher')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-paper-acct-nse_inr')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-paper-acct-exness_usd')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-paper-acct-coindcx_usd')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-paper-acct-binance_usd')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-trade-subtab-coindcx-live')).not.toBeInTheDocument();

    // Unified Paper Desk displays ALL positions & pending orders without switching brokers
    expect(screen.getByTestId('mobile-paper-pos-pos-btc')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-paper-pos-pos-nifty')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-paper-pending-ord-eth')).toBeInTheDocument();

    // Blotter filter tabs work cleanly
    fireEvent.click(screen.getByTestId('mobile-paper-blotter-positions'));
    expect(screen.getByTestId('mobile-paper-pos-pos-btc')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-paper-pending-ord-eth')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('mobile-paper-blotter-orders'));
    expect(screen.getByTestId('mobile-paper-pending-ord-eth')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-paper-pos-pos-btc')).not.toBeInTheDocument();
  });

  it('Trading-Enabled Broker mode shows ONLY brokers where trading is enabled', () => {
    render(
      <MobileTradeAlertsScreen
        palette={OBSIDIAN_PALETTE}
        activeSymbol={ACTIVE_SYMBOL}
        livePrice={94500}
        activePaperAccountId="coindcx_usd"
        onSelectPaperAccount={vi.fn()}
        paperWallets={createDefaultPaperWallets(100000, 1000000, 1)}
        paperEquity={100000}
        openUnrealizedPnl={0}
        positions={[]}
        closedTrades={[]}
        quotes={{}}
        onClosePosition={vi.fn()}
        onResetPaperAccount={vi.fn()}
        onOpenChartSymbol={vi.fn()}
        alertsCount={0}
        renderAlertsBody={() => null}
        allowCoinDcxRealTrading={false}
        visibleBrokerAccountIds={['coindcx_usd']}
      />,
    );

    expect(screen.getByTestId('mobile-paper-account-switcher')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-paper-acct-coindcx_usd')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-paper-acct-nse_inr')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-paper-acct-exness_usd')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-paper-acct-binance_usd')).not.toBeInTheDocument();
  });
});
