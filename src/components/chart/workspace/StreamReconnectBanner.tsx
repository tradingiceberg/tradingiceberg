import React from 'react';
import { useAppStore } from '../../../store/useAppStore';
import { formatFriendlyFeedMessage } from './chartWorkspaceHelpers';

export const StreamReconnectBanner: React.FC = React.memo(() => {
  const streamState = useAppStore((s) => s.streamState);
  const streamError = useAppStore((s) => s.streamError);
  const isReplayActive = useAppStore((s) => s.isReplayActive);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const appTheme = useAppStore((s) => s.appTheme);

  if (
    isReplayActive ||
    (streamState !== 'RECONNECTING' &&
      streamState !== 'STALLED' &&
      streamState !== 'THROTTLED' &&
      streamState !== 'ERROR')
  ) {
    return null;
  }

  const friendlyErr = formatFriendlyFeedMessage(streamError);
  const isAmberNotice =
    streamState === 'RECONNECTING' ||
    streamState === 'STALLED' ||
    streamState === 'THROTTLED';
  const isLight = appTheme === 'light';
  const statusTitle =
    streamState === 'STALLED'
      ? 'Feed Stalled — Auto-Resyncing'
      : streamState === 'THROTTLED'
        ? 'Broker Rate Limit (Cached View Active)'
        : streamState === 'RECONNECTING'
          ? 'Reconnecting Live Feed'
          : 'Feed Notice';

  return (
    <div
      data-testid="chart-stream-reconnect-banner"
      role="status"
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        pointerEvents: 'none',
        background: isAmberNotice
          ? isLight
            ? 'rgba(254, 243, 199, 0.94)'
            : 'rgba(24, 18, 8, 0.90)'
          : isLight
            ? 'rgba(254, 226, 226, 0.94)'
            : 'rgba(28, 12, 16, 0.90)',
        borderBottom: `1px solid ${
          isAmberNotice
            ? isLight
              ? '#F59E0B'
              : 'rgba(251, 191, 36, 0.36)'
            : isLight
              ? '#EF4444'
              : 'rgba(242, 54, 69, 0.38)'
        }`,
        color: isAmberNotice
          ? isLight
            ? '#92400E'
            : '#FCD34D'
          : isLight
            ? '#991B1B'
            : '#FCA5A5',
        backdropFilter: 'blur(8px)',
        fontSize: 11.5,
        fontWeight: isLight ? 600 : 500,
        fontFamily: 'var(--font-ui)',
        padding: '5px 14px',
        zIndex: 24,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
      }}
    >
      <span
        style={{
          width: 7,
          height: 7,
          borderRadius: 99,
          background: isAmberNotice
            ? isLight
              ? '#D97706'
              : '#FBBF24'
            : isLight
              ? '#DC2626'
              : '#F87171',
          boxShadow: isAmberNotice
            ? isLight
              ? '0 0 0 2px rgba(217, 119, 6, 0.18)'
              : '0 0 6px rgba(251, 191, 36, 0.65)'
            : isLight
              ? '0 0 0 2px rgba(220, 38, 38, 0.18)'
              : '0 0 6px rgba(248, 113, 113, 0.65)',
          flexShrink: 0,
        }}
      />
      <span>
        {statusTitle} ({selectedSymbol} · {activeTimeframe})
        {friendlyErr ? ` — ${friendlyErr}` : ''}
      </span>
    </div>
  );
});
