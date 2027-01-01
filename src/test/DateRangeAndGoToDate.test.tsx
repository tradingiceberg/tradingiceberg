import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DATE_RANGE_DAY_MS,
  DATE_RANGE_PRESETS,
  MAX_DATE_RANGE_DAYS,
  MAX_DATE_RANGE_MS,
  computeLogicalRangeCenteredOnDate,
  computeLogicalRangeForTimeWindow,
  getGoToDateInputBounds,
  resolveDateRangeTarget,
  resolveGoToDateTarget,
} from '../chart-engine/date-range-presets';
import { ChartDateRangeBar } from '../components/chart/ChartDateRangeBar';

describe('Bottom-Left 3Y Date Range Quick-Jump Bar & Go to Date', () => {
  afterEach(() => {
    cleanup();
  });

  it('caps presets at 3Y (1D..3Y, no 5Y/All) and resolves smart timeframes & YTD cleanly', () => {
    const ids = DATE_RANGE_PRESETS.map((p) => p.id);
    expect(ids).toEqual(['1D', '5D', '1M', '3M', '6M', 'YTD', '1Y', '2Y', '3Y']);
    expect(MAX_DATE_RANGE_DAYS).toBe(1_096);

    const anchorMs = Date.UTC(2026, 11, 20, 12, 0, 0); // 2026-12-20T12:00:00Z

    // 1D preserves 5m, but switches 1D -> 5m
    const r1dKeep = resolveDateRangeTarget('1D', '5m', anchorMs);
    expect(r1dKeep.targetTimeframe).toBe('5m');
    expect(r1dKeep.shouldSwitchTimeframe).toBe(false);
    expect(r1dKeep.endMs - r1dKeep.startMs).toBe(DATE_RANGE_DAY_MS);

    const r1dSwitch = resolveDateRangeTarget('1D', '1D', anchorMs);
    expect(r1dSwitch.targetTimeframe).toBe('5m');
    expect(r1dSwitch.shouldSwitchTimeframe).toBe(true);

    // YTD resolves to Jan 1 UTC of the anchor year
    const rYtd = resolveDateRangeTarget('YTD', '15m', anchorMs);
    expect(rYtd.startMs).toBe(Date.UTC(2026, 0, 1, 0, 0, 0));
    expect(rYtd.endMs).toBe(anchorMs);
    expect(rYtd.targetTimeframe).toBe('1D');
    expect(rYtd.shouldSwitchTimeframe).toBe(true);

    // 2Y resolves to 730 days and 3Y resolves to MAX_DATE_RANGE_MS (1096 days)
    const r2y = resolveDateRangeTarget('2Y', '5m', anchorMs);
    expect(r2y.endMs - r2y.startMs).toBe(730 * DATE_RANGE_DAY_MS);
    expect(r2y.targetTimeframe).toBe('1D');
    expect(r2y.shouldSwitchTimeframe).toBe(true);

    const r3y = resolveDateRangeTarget('3Y', '15m', anchorMs);
    expect(r3y.endMs - r3y.startMs).toBe(MAX_DATE_RANGE_MS);
    expect(r3y.targetTimeframe).toBe('1D');
    expect(r3y.shouldSwitchTimeframe).toBe(true);

    const r2yWeekly = resolveDateRangeTarget('2Y', '1W', anchorMs);
    expect(r2yWeekly.targetTimeframe).toBe('1W');
    expect(r2yWeekly.shouldSwitchTimeframe).toBe(false);
  });

  it('clamps Go-to-Date strictly to [anchorMs - 3Y, anchorMs] (Bar Replay safe) and auto-adjusts fine timeframes', () => {
    const replayAnchorMs = Date.UTC(2026, 5, 15, 10, 0, 0); // 2026-06-15

    // Attempt to jump 5 years back -> clamped to exact 2Y floor + switches 1m -> 1D
    const fiveYearsBack = replayAnchorMs - 5 * 365 * DATE_RANGE_DAY_MS;
    const clampedOld = resolveGoToDateTarget(fiveYearsBack, '1m', replayAnchorMs);
    expect(clampedOld.clampedToMin).toBe(true);
    expect(clampedOld.targetMs).toBe(replayAnchorMs - MAX_DATE_RANGE_MS);
    expect(clampedOld.targetTimeframe).toBe('1D');
    expect(clampedOld.shouldSwitchTimeframe).toBe(true);

    // Attempt to jump past active Bar Replay cursor -> clamped to replayAnchorMs (zero future leak!)
    const futureDate = replayAnchorMs + 30 * DATE_RANGE_DAY_MS;
    const clampedFuture = resolveGoToDateTarget(futureDate, '15m', replayAnchorMs);
    expect(clampedFuture.clampedToMax).toBe(true);
    expect(clampedFuture.targetMs).toBe(replayAnchorMs);
    expect(clampedFuture.shouldSwitchTimeframe).toBe(false);

    // Jump 2 months back on 5m -> switches cleanly to 4h
    const twoMonthsBack = replayAnchorMs - 60 * DATE_RANGE_DAY_MS;
    const mediumJump = resolveGoToDateTarget(twoMonthsBack, '5m', replayAnchorMs);
    expect(mediumJump.clampedToMin).toBe(false);
    expect(mediumJump.targetTimeframe).toBe('4h');
  });

  it('computes accurate binary-searched logical ranges for both time windows and centered dates', () => {
    const start = Date.UTC(2025, 0, 1);
    const dailyCandles = Array.from({ length: 730 }, (_, i) => ({
      openTimeMs: start + i * DATE_RANGE_DAY_MS,
    }));

    const anchor = dailyCandles[dailyCandles.length - 1].openTimeMs;
    const range1Y = computeLogicalRangeForTimeWindow(
      dailyCandles,
      anchor - 365 * DATE_RANGE_DAY_MS,
      anchor,
      4,
    );
    expect(range1Y).not.toBeNull();
    expect(range1Y!.from).toBeGreaterThanOrEqual(355);
    expect(range1Y!.from).toBeLessThanOrEqual(370);
    expect(range1Y!.to).toBeGreaterThan(729);

    const midTarget = start + 200 * DATE_RANGE_DAY_MS;
    const centered = computeLogicalRangeCenteredOnDate(dailyCandles, midTarget, 80);
    expect(centered).not.toBeNull();
    expect(centered!.matchedIndex).toBe(200);
    expect(centered!.from).toBe(160);
    expect(centered!.to).toBe(240);
  });

  it('renders ChartDateRangeBar (1D..2Y + Go to Date popover), enforces 2Y min/max bounds, and submits target date', () => {
    const anchorMs = Date.UTC(2026, 11, 20, 12, 0, 0);
    const bounds = getGoToDateInputBounds(anchorMs);
    const onSelectPreset = vi.fn();
    const onGoToDate = vi.fn();

    render(
      <ChartDateRangeBar
        activePreset="1M"
        anchorMs={anchorMs}
        isDarkTheme={true}
        isReplayActive={false}
        onSelectPreset={onSelectPreset}
        onGoToDate={onGoToDate}
      />,
    );

    expect(screen.getByTestId('chart-date-range-footer')).toBeTruthy();
    expect(screen.getByTestId('date-range-btn-1D')).toBeTruthy();
    expect(screen.getByTestId('date-range-btn-2Y')).toBeTruthy();
    expect(screen.getByTestId('date-range-btn-3Y')).toBeTruthy();
    expect(screen.queryByTestId('date-range-btn-5Y')).toBeNull();
    expect(screen.queryByTestId('date-range-btn-All')).toBeNull();

    // Click 2Y preset
    fireEvent.click(screen.getByTestId('date-range-btn-2Y'));
    expect(onSelectPreset).toHaveBeenCalledWith('2Y');

    // Open Go-to-Date popover & verify 2Y min/max bounds
    fireEvent.click(screen.getByTestId('go-to-date-btn'));
    const dateInput = screen.getByTestId('go-to-date-input') as HTMLInputElement;
    const timeInput = screen.getByTestId('go-to-time-input') as HTMLInputElement;
    expect(dateInput.min).toBe(bounds.minIsoDate);
    expect(dateInput.max).toBe(bounds.maxIsoDate);

    fireEvent.change(dateInput, { target: { value: '2026-06-10' } });
    fireEvent.change(timeInput, { target: { value: '14:30' } });
    fireEvent.click(screen.getByTestId('go-to-date-submit'));

    expect(onGoToDate).toHaveBeenCalledWith(Date.UTC(2026, 5, 10, 14, 30, 0));
    expect(screen.queryByTestId('go-to-date-popover')).toBeNull();

    // Open again and verify Escape closes cleanly
    fireEvent.click(screen.getByTestId('go-to-date-btn'));
    expect(screen.getByTestId('go-to-date-popover')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('go-to-date-popover')).toBeNull();
  });
});
