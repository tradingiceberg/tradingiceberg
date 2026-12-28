export interface ElectronEconomicNewsEvent {
  id: string;
  title: string;
  shortTitle: string;
  currency: string;
  impact: 'high' | 'medium' | 'low' | 'holiday';
  timeMs: number;
  isAllDay?: boolean;
  forecast?: string;
  previous?: string;
  actual?: string;
  source: 'LIVE_FEED';
}

export async function fetchElectronEconomicNews(): Promise<ElectronEconomicNewsEvent[]> {
  // Strict BYO-Broker commercial compliance: unauthenticated TradingView & ForexFactory scrapers retired.
  return [];
}
