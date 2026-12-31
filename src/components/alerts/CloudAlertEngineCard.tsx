/**
 * 24/7 Cloud Real-Time Alert Engine Settings & Status Card
 *
 * Shared across Desktop (Electron), Web Terminal, and Android Mobile.
 * Lets users configure encrypted Telegram Bot, Email (Resend), Push (FCM),
 * HTTPS Webhook, and evaluation cadence (10s / 15s / 30s / 60s) backed by
 * their personal Cloudflare SQLite Durable Object (`UserAlertEngineDO`).
 */

import React, { useEffect, useState } from 'react';
import {
  BellRing,
  ChevronDown,
  ChevronRight,
  Cloud,
  Mail,
  Play,
  Send,
  ShieldCheck,
  Webhook,
} from 'lucide-react';
import { sharedCloudSyncClient } from '../../services/cloudSyncClient';
import {
  fetchCloudAlertStatus,
  runCloudAlertsNow,
  saveCloudAlertChannels,
  testCloudAlertChannel,
  type CloudAlertStatusResponse,
} from '../../services/cloudAlertsClient';

export interface CloudAlertCardPalette {
  surface: string;
  inputBg: string;
  border: string;
  text: string;
  muted: string;
  accent: string;
  green: string;
  red: string;
}

const DEFAULT_PALETTE: CloudAlertCardPalette = {
  surface: 'rgba(255, 255, 255, 0.03)',
  inputBg: 'rgba(0, 0, 0, 0.25)',
  border: 'var(--border-color, #2a2e39)',
  text: 'var(--text-primary, #d1d4dc)',
  muted: 'var(--text-secondary, #787b86)',
  accent: '#2962ff',
  green: '#10b981',
  red: '#f43f5e',
};

export const CloudAlertEngineCard: React.FC<{
  compact?: boolean;
  palette?: Partial<CloudAlertCardPalette>;
}> = ({ compact = false, palette }) => {
  const P: CloudAlertCardPalette = { ...DEFAULT_PALETTE, ...(palette || {}) };
  const [expanded, setExpanded] = useState(false);
  const [signedIn, setSignedIn] = useState<boolean>(() => Boolean(sharedCloudSyncClient.getState().token));
  const [status, setStatus] = useState<CloudAlertStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // Editable form fields
  const [enabled, setEnabled] = useState(true);
  const [cadenceSec, setCadenceSec] = useState(15);
  const [pushEnabled, setPushEnabled] = useState(true);
  const [telegramEnabled, setTelegramEnabled] = useState(false);
  const [telegramToken, setTelegramToken] = useState('');
  const [telegramChatId, setTelegramChatId] = useState('');
  const [emailEnabled, setEmailEnabled] = useState(false);
  const [emailAddress, setEmailAddress] = useState('');
  const [webhookEnabled, setWebhookEnabled] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState('');

  const hydrateFromStatus = (st: CloudAlertStatusResponse) => {
    setStatus(st);
    setEnabled(st.channels.enabled);
    setCadenceSec(st.channels.cadenceSec);
    setPushEnabled(st.channels.pushEnabled);
    setTelegramEnabled(st.channels.telegramEnabled);
    setTelegramChatId(st.channels.telegramChatId || '');
    setEmailEnabled(st.channels.emailEnabled);
    setEmailAddress(st.channels.emailAddress || sharedCloudSyncClient.getState().user?.email || '');
    setWebhookEnabled(st.channels.webhookEnabled);
    setWebhookUrl(st.channels.webhookUrl || '');
  };

  const loadStatus = async (silent = false) => {
    const cs = sharedCloudSyncClient.getState();
    const hasTok = Boolean(cs.token || cs.refreshToken);
    setSignedIn(hasTok);
    if (!hasTok) {
      setStatus(null);
      return;
    }
    if (!silent) setLoading(true);
    try {
      const st = await fetchCloudAlertStatus();
      if (st) hydrateFromStatus(st);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    void loadStatus();
    let prevAuthKey = `${Boolean(sharedCloudSyncClient.getState().token || sharedCloudSyncClient.getState().refreshToken)}:${sharedCloudSyncClient.getState().user?.id || ''}`;
    const unsub = sharedCloudSyncClient.subscribe((next) => {
      const hasTok = Boolean(next.token || next.refreshToken);
      const nextAuthKey = `${hasTok}:${next.user?.id || ''}`;
      if (nextAuthKey === prevAuthKey) return; // Ignore sync heartbeats so user's unsaved form edits are never wiped!
      prevAuthKey = nextAuthKey;
      setSignedIn(hasTok);
      if (hasTok) void loadStatus();
      else setStatus(null);
    });
    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await saveCloudAlertChannels({
        enabled,
        cadenceSec,
        pushEnabled,
        telegramEnabled,
        ...(telegramToken.trim() ? { telegramBotToken: telegramToken.trim() } : {}),
        telegramChatId: telegramChatId.trim() || null,
        emailEnabled,
        emailAddress: emailAddress.trim() || null,
        webhookEnabled,
        webhookUrl: webhookUrl.trim() || null,
      });
      if (res.ok) {
        setTelegramToken('');
        setFeedback({ ok: true, text: res.message || '24/7 Cloud alert channels saved.' });
        await loadStatus();
      } else {
        setFeedback({ ok: false, text: res.error || 'Failed to save settings.' });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (ch: 'push' | 'telegram' | 'email' | 'webhook') => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await testCloudAlertChannel(ch);
      const rawDetail = res.receipts[0]?.detail || '';
      const friendlyDetail =
        rawDetail === 'telegram_not_configured'
          ? 'Enter Bot Token & Chat ID and click Save first'
          : rawDetail === 'resend_not_configured'
            ? 'Email provider (RESEND_API_KEY) not configured on Worker'
            : rawDetail === 'webhook_not_configured'
              ? 'Enter HTTPS Webhook URL and click Save first'
              : rawDetail === 'no_registered_devices' || rawDetail === 'no_devices'
                ? 'No Push device registered yet'
                : rawDetail;
      setFeedback({
        ok: res.ok,
        text: res.ok
          ? `${ch.toUpperCase()} test delivered ✓`
          : `${ch.toUpperCase()} failed${friendlyDetail ? `: ${friendlyDetail}` : ''}`,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleClearTelegram = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await saveCloudAlertChannels({ clearTelegramToken: true, telegramEnabled: false });
      if (res.ok) {
        setTelegramToken('');
        setTelegramEnabled(false);
        setFeedback({ ok: true, text: 'Telegram Bot token wiped from encrypted Cloud Vault.' });
        await loadStatus(true);
      } else {
        setFeedback({ ok: false, text: res.error || 'Could not wipe Telegram token.' });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleRunNow = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await runCloudAlertsNow();
      if (res.ok) {
        setFeedback({
          ok: true,
          text: `Checked ${res.activeAlerts ?? 0} active cloud alerts · ${res.triggered ?? 0} triggered.`,
        });
        await loadStatus();
      } else {
        setFeedback({ ok: false, text: res.error || 'Cloud check failed.' });
      }
    } finally {
      setSaving(false);
    }
  };

  const isArmed = Boolean(status?.engine?.armed || (status?.channels.enabled && (status?.activeAlertsCount ?? 0) > 0));
  const pillStyle = (active: boolean): React.CSSProperties => ({
    padding: '1px 5px',
    borderRadius: 4,
    fontSize: 9.5,
    fontWeight: 700,
    backgroundColor: active ? 'rgba(16, 185, 129, 0.16)' : 'rgba(148, 163, 184, 0.12)',
    color: active ? P.green : P.muted,
    border: `1px solid ${active ? 'rgba(16, 185, 129, 0.35)' : P.border}`,
  });

  const inputStyle: React.CSSProperties = {
    width: '100%',
    boxSizing: 'border-box',
    padding: compact ? '5px 7px' : '6px 8px',
    borderRadius: 5,
    border: `1px solid ${P.border}`,
    backgroundColor: P.inputBg,
    color: P.text,
    fontSize: 11,
    outline: 'none',
  };

  return (
    <div
      data-testid="cloud-alert-engine-card"
      style={{
        margin: compact ? '0' : '8px 10px 4px',
        borderRadius: 7,
        border: `1px solid ${P.border}`,
        backgroundColor: P.surface,
        overflow: 'hidden',
      }}
    >
      {/* Compact Header Toggle */}
      <button
        type="button"
        data-testid="cloud-alert-engine-toggle"
        onClick={() => {
          const next = !expanded;
          setExpanded(next);
          if (next && signedIn) void loadStatus(Boolean(status));
        }}
        style={{
          width: '100%',
          padding: compact ? '7px 8px' : '8px 10px',
          background: 'transparent',
          border: 'none',
          color: P.text,
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <Cloud size={13} color={isArmed ? P.green : P.accent} />
          <span style={{ fontSize: 11, fontWeight: 700 }}>24/7 Cloud Alerts</span>
          <span
            data-testid="cloud-alert-engine-badge"
            style={{
              fontSize: 9,
              fontWeight: 800,
              padding: '1px 5px',
              borderRadius: 4,
              backgroundColor: !signedIn
                ? 'rgba(148,163,184,0.15)'
                : isArmed
                  ? 'rgba(16,185,129,0.18)'
                  : 'rgba(41,98,255,0.16)',
              color: !signedIn ? P.muted : isArmed ? P.green : P.accent,
            }}
          >
            {!signedIn
              ? 'SIGN IN'
              : isArmed
                ? `LIVE ${status?.channels.cadenceSec ?? cadenceSec}s`
                : 'IDLE ($0)'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {signedIn && status && (
            <>
              <span style={pillStyle(status.channels.pushEnabled && status.registeredPushDevices > 0)}>Push</span>
              <span style={pillStyle(status.channels.telegramEnabled && status.channels.telegramTokenConfigured)}>TG</span>
              <span style={pillStyle(status.channels.emailEnabled && status.emailProviderConfigured)}>Mail</span>
            </>
          )}
          {expanded ? <ChevronDown size={13} color={P.muted} /> : <ChevronRight size={13} color={P.muted} />}
        </div>
      </button>

      {expanded && (
        <div
          data-testid="cloud-alert-engine-body"
          style={{
            padding: compact ? '8px' : '8px 10px 10px',
            borderTop: `1px solid ${P.border}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            fontSize: 11,
          }}
        >
          {!signedIn ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, color: P.muted, lineHeight: 1.45 }}>
              <div>
                Sign in to <strong>TradingIceberg Cloud Sync</strong> to run Price, Trendline &amp; Indicator alerts 24/7 on Cloudflare Edge — even when your laptop &amp; phone are closed.
              </div>
              {typeof window !== 'undefined' && Boolean(window.insiderview?.__isWebRuntime) && (
                <a
                  href={sharedCloudSyncClient.getWebSsoLoginUrl()}
                  data-testid="cloud-alert-web-signin-cta"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    padding: '6px 10px',
                    borderRadius: 6,
                    backgroundColor: P.accent,
                    color: '#FFFFFF',
                    fontSize: 11,
                    fontWeight: 700,
                    textDecoration: 'none',
                  }}
                >
                  Sign In on TradingIceberg
                </a>
              )}
            </div>
          ) : (
            <form onSubmit={(e) => void handleSave(e)} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    data-testid="cloud-alert-enabled-checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                  />
                  <span>Monitor alerts 24/7 in Cloud</span>
                </label>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ fontSize: 10, color: P.muted }}>Check:</span>
                  <select
                    data-testid="cloud-alert-cadence-select"
                    value={String(cadenceSec)}
                    onChange={(e) => setCadenceSec(Number(e.target.value))}
                    style={{
                      padding: '2px 5px',
                      borderRadius: 4,
                      border: `1px solid ${P.border}`,
                      backgroundColor: P.inputBg,
                      color: P.text,
                      fontSize: 10.5,
                    }}
                  >
                    <option value="10">10s</option>
                    <option value="15">15s</option>
                    <option value="30">30s</option>
                    <option value="60">60s</option>
                  </select>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10, color: P.muted }}>
                <ShieldCheck size={12} color={P.green} />
                <span>
                  Uses your connected personal Indian/cTrader/MT5 brokers · sleeps automatically when market is closed or 0 alerts active.
                </span>
              </div>

              {/* Push Notification Toggle */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={pushEnabled}
                    onChange={(e) => setPushEnabled(e.target.checked)}
                  />
                  <BellRing size={12} />
                  <span>Mobile / Web Push ({status?.registeredPushDevices ?? 0} devices)</span>
                </label>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleTest('push')}
                  style={{
                    padding: '2px 6px',
                    borderRadius: 4,
                    border: `1px solid ${P.border}`,
                    background: 'transparent',
                    color: P.text,
                    fontSize: 10,
                    cursor: 'pointer',
                  }}
                >
                  Test
                </button>
              </div>

              {/* Encrypted Telegram Vault */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontWeight: 600 }}>
                    <input
                      type="checkbox"
                      data-testid="cloud-alert-telegram-enabled"
                      checked={telegramEnabled}
                      onChange={(e) => setTelegramEnabled(e.target.checked)}
                    />
                    <Send size={12} />
                    <span>Telegram Bot (24/7 Encrypted)</span>
                  </label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    {status?.channels.telegramTokenConfigured && (
                      <button
                        type="button"
                        data-testid="cloud-alert-wipe-telegram-btn"
                        disabled={saving}
                        onClick={() => void handleClearTelegram()}
                        style={{
                          padding: '2px 6px',
                          borderRadius: 4,
                          border: `1px solid rgba(244,63,94,0.4)`,
                          background: 'rgba(244,63,94,0.1)',
                          color: P.red,
                          fontSize: 10,
                          cursor: 'pointer',
                        }}
                      >
                        Wipe
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="cloud-alert-test-telegram-btn"
                      disabled={saving}
                      onClick={() => void handleTest('telegram')}
                      style={{
                        padding: '2px 6px',
                        borderRadius: 4,
                        border: `1px solid ${P.border}`,
                        background: 'transparent',
                        color: P.text,
                        fontSize: 10,
                        cursor: 'pointer',
                      }}
                    >
                      Test
                    </button>
                  </div>
                </div>
                {telegramEnabled && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                    <input
                      type="password"
                      data-testid="cloud-alert-telegram-token"
                      value={telegramToken}
                      onChange={(e) => setTelegramToken(e.target.value)}
                      placeholder={
                        status?.channels.telegramTokenConfigured
                          ? `Saved (${status.channels.telegramTokenMasked || '****'})`
                          : 'Bot Token (@BotFather)'
                      }
                      autoComplete="off"
                      style={inputStyle}
                    />
                    <input
                      type="text"
                      data-testid="cloud-alert-telegram-chatid"
                      value={telegramChatId}
                      onChange={(e) => setTelegramChatId(e.target.value)}
                      placeholder="Chat ID (e.g. 123456789)"
                      style={inputStyle}
                    />
                  </div>
                )}
              </div>

              {/* Email Alerts (Resend) */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontWeight: 600 }}>
                    <input
                      type="checkbox"
                      data-testid="cloud-alert-email-enabled"
                      checked={emailEnabled}
                      onChange={(e) => setEmailEnabled(e.target.checked)}
                    />
                    <Mail size={12} />
                    <span>Email Alerts</span>
                  </label>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleTest('email')}
                    style={{
                      padding: '2px 6px',
                      borderRadius: 4,
                      border: `1px solid ${P.border}`,
                      background: 'transparent',
                      color: P.text,
                      fontSize: 10,
                      cursor: 'pointer',
                    }}
                  >
                    Test
                  </button>
                </div>
                {emailEnabled && (
                  <input
                    type="email"
                    data-testid="cloud-alert-email-input"
                    value={emailAddress}
                    onChange={(e) => setEmailAddress(e.target.value)}
                    placeholder="you@example.com"
                    style={inputStyle}
                  />
                )}
              </div>

              {/* Optional HTTPS Webhook */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontWeight: 600 }}>
                    <input
                      type="checkbox"
                      data-testid="cloud-alert-webhook-enabled"
                      checked={webhookEnabled}
                      onChange={(e) => setWebhookEnabled(e.target.checked)}
                    />
                    <Webhook size={12} />
                    <span>HTTPS Webhook (Algo / Discord)</span>
                  </label>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleTest('webhook')}
                    style={{
                      padding: '2px 6px',
                      borderRadius: 4,
                      border: `1px solid ${P.border}`,
                      background: 'transparent',
                      color: P.text,
                      fontSize: 10,
                      cursor: 'pointer',
                    }}
                  >
                    Test
                  </button>
                </div>
                {webhookEnabled && (
                  <input
                    type="url"
                    data-testid="cloud-alert-webhook-input"
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    placeholder="https://hooks.example.com/alerts"
                    style={inputStyle}
                  />
                )}
              </div>

              {feedback && (
                <div
                  data-testid="cloud-alert-feedback"
                  style={{
                    padding: '5px 7px',
                    borderRadius: 5,
                    fontSize: 10.5,
                    fontWeight: 600,
                    backgroundColor: feedback.ok ? 'rgba(16,185,129,0.14)' : 'rgba(244,63,94,0.14)',
                    color: feedback.ok ? P.green : P.red,
                  }}
                >
                  {feedback.text}
                </div>
              )}

              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="submit"
                  data-testid="cloud-alert-save-btn"
                  disabled={saving || loading}
                  style={{
                    flex: 1,
                    padding: '6px 10px',
                    borderRadius: 5,
                    border: 'none',
                    backgroundColor: P.accent,
                    color: '#FFFFFF',
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: saving ? 'wait' : 'pointer',
                  }}
                >
                  {saving ? 'Saving…' : 'Save 24/7 Channels'}
                </button>
                <button
                  type="button"
                  data-testid="cloud-alert-run-now-btn"
                  disabled={saving || loading}
                  onClick={() => void handleRunNow()}
                  title="Evaluate all active alerts on Cloudflare Edge right now"
                  style={{
                    padding: '6px 9px',
                    borderRadius: 5,
                    border: `1px solid ${P.border}`,
                    background: 'transparent',
                    color: P.text,
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: saving ? 'wait' : 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  <Play size={11} />
                  <span>Check Now</span>
                </button>
              </div>

              {/* Recent 24/7 Cloud Trigger History */}
              {status && status.recentDeliveries.length > 0 && (
                <div style={{ borderTop: `1px solid ${P.border}`, paddingTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ fontSize: 9.5, fontWeight: 700, color: P.muted, textTransform: 'uppercase' }}>
                    Recent 24/7 Cloud Triggers ({status.recentDeliveries.length})
                  </div>
                  {status.recentDeliveries.slice(0, 4).map((d) => (
                    <div
                      key={d.id}
                      style={{
                        padding: '4px 6px',
                        borderRadius: 4,
                        backgroundColor: P.inputBg,
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 6,
                        fontSize: 10,
                      }}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        <strong>{d.symbol}</strong> @ {d.triggerPrice} · {d.quoteSource}
                      </span>
                      <span style={{ color: P.muted, flexShrink: 0 }}>
                        {new Date(d.createdAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </form>
          )}
        </div>
      )}
    </div>
  );
};
