/**
 * Central Platform Feature Flags (Desktop · Web · Android)
 *
 * Flip `LIVE_BROKER_EXECUTION_ENABLED` to `true` once broker vendor empanelment
 * / partner approvals are active to re-enable all existing real-money live
 * order execution UI & routing without restoring deleted code.
 */

export const LIVE_BROKER_EXECUTION_ENABLED = false;

export const LIVE_EXECUTION_COMING_SOON_BADGE = 'COMING SOON';
export const LIVE_EXECUTION_COMING_SOON_TITLE = 'Live Broker Execution · Coming Soon';
export const LIVE_EXECUTION_COMING_SOON_MESSAGE =
  'Real-money broker order execution is coming soon across Desktop, Web & Android. Connect your broker for Live Market Data Feeds and practice risk-free with Paper Trading today.';

let liveBrokerExecutionTestOverride: boolean | null = null;

export function isLiveBrokerExecutionEnabled(): boolean {
  return liveBrokerExecutionTestOverride !== null
    ? liveBrokerExecutionTestOverride
    : LIVE_BROKER_EXECUTION_ENABLED;
}

export function setLiveBrokerExecutionOverrideForTests(override: boolean | null): void {
  liveBrokerExecutionTestOverride = override;
}
