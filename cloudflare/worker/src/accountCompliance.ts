/**
 * Google Play Store Compliance Module for Insiderview Cloud Edge Worker:
 *  - Permanent Account & Cloud Data Deletion (`DELETE /api/auth/account` + web form `/account-delete`)
 *  - Public hosted Privacy Policy (`GET /privacy`)
 *  - Public hosted Terms of Service & Paper-Trading / Non-SEBI Disclaimer (`GET /terms`)
 */

import { isValidEmail, normalizeEmail, verifyPassword } from './auth';
import { deleteOtpCache } from './authOAuthOtp';
import { clearExnessDirectCaches } from './exnessDirectApi';
import { revokeAllUserSessions } from './sessionSecurity';
import type { WorkerEnv } from './types';

const DUMMY_PBKDF2_HASH =
  'pbkdf2_sha256$100000$00112233445566778899aabbccddeeff$00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';

export interface AccountDeletionResult {
  ok: boolean;
  deleted: boolean;
  userId?: string;
  clearedScopes?: string[];
  error?: string;
}

/**
 * Permanently erases a user account and ALL associated synced cloud data, push tokens,
 * encrypted broker connections, and auth artifacts from Cloudflare D1.
 */
export async function permanentlyDeleteUserAccount(
  env: WorkerEnv,
  userId: string,
  userEmail?: string | null,
): Promise<AccountDeletionResult> {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) {
    return { ok: false, deleted: false, error: 'Valid userId is required.' };
  }

  let resolvedEmail = userEmail ? normalizeEmail(userEmail) : '';
  if (!resolvedEmail) {
    try {
      const row = await env.DB.prepare('SELECT email FROM users WHERE id = ?')
        .bind(cleanUserId)
        .first<{ email: string }>();
      if (row?.email) resolvedEmail = normalizeEmail(row.email);
    } catch {
      // Best-effort email lookup
    }
  }

  const clearedScopes: string[] = [];
  const criticalFailures: string[] = [];
  const tryDelete = async (scope: string, sql: string, critical: boolean, ...binds: unknown[]) => {
    try {
      await env.DB.prepare(sql).bind(...binds).run();
      clearedScopes.push(scope);
    } catch (err) {
      const msg = String(err instanceof Error ? err.message : err || '').toLowerCase();
      const missingTable = msg.includes('no such table') || msg.includes('no such column');
      if (critical && !missingTable) {
        criticalFailures.push(scope);
      }
    }
  };

  // Delete all dependent user data BEFORE deleting `users` or revoking the caller's session so
  // any transient D1 error leaves the account intact and allows the user to cleanly retry!
  await tryDelete('user_broker_connections', 'DELETE FROM user_broker_connections WHERE user_id = ?', true, cleanUserId);
  clearExnessDirectCaches(cleanUserId);
  await tryDelete('mt5_bridge_commands', 'DELETE FROM mt5_bridge_commands WHERE user_id = ?', true, cleanUserId);
  await tryDelete('mt5_bridge_state', 'DELETE FROM mt5_bridge_state WHERE user_id = ?', true, cleanUserId);
  await tryDelete('coindcx_order_idempotency', 'DELETE FROM coindcx_order_idempotency WHERE user_id = ?', true, cleanUserId);
  await tryDelete('user_trading_risk_caps', 'DELETE FROM user_trading_risk_caps WHERE user_id = ?', true, cleanUserId);
  await tryDelete('user_daily_trading_usage', 'DELETE FROM user_daily_trading_usage WHERE user_id = ?', true, cleanUserId);
  await tryDelete('user_known_devices', 'DELETE FROM user_known_devices WHERE user_id = ?', true, cleanUserId);
  await tryDelete('security_audit_logs', 'DELETE FROM security_audit_logs WHERE user_id = ?', true, cleanUserId);
  await tryDelete('oauth_identities', 'DELETE FROM oauth_identities WHERE user_id = ?', true, cleanUserId);
  await tryDelete('sync_entities', 'DELETE FROM sync_entities WHERE user_id = ?', true, cleanUserId);
  await tryDelete('push_device_tokens', 'DELETE FROM push_device_tokens WHERE user_id = ?', true, cleanUserId);
  await tryDelete('ai_daily_quota', 'DELETE FROM ai_daily_quota WHERE subject_key = ?', true, `user:${cleanUserId}`);
  await tryDelete('ai_monthly_quota', 'DELETE FROM ai_monthly_quota WHERE subject_key = ?', false, `user:${cleanUserId}`);
  await tryDelete('user_ai_wallet', 'DELETE FROM user_ai_wallet WHERE user_id = ?', true, cleanUserId);
  await tryDelete('ai_credit_ledger', 'DELETE FROM ai_credit_ledger WHERE user_id = ?', true, cleanUserId);
  await tryDelete('revoked_jwt_ids', 'DELETE FROM revoked_jwt_ids WHERE user_id = ?', false, cleanUserId);
  await tryDelete('security_integrity_nonces', 'DELETE FROM security_integrity_nonces WHERE user_id = ?', false, cleanUserId);
  // Purge pending OAuth handshakes keyed by `state` (neither table has a `user_id` column)
  const escapedUserIdForJson = cleanUserId.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
  await tryDelete(
    'oauth_session_refresh_tokens',
    `DELETE FROM oauth_session_refresh_tokens WHERE state IN (SELECT state FROM oauth_pending_sessions WHERE user_json LIKE ? ESCAPE '\\')`,
    false,
    `%"id":"${escapedUserIdForJson}"%`,
  );
  await tryDelete(
    'oauth_pending_sessions',
    `DELETE FROM oauth_pending_sessions WHERE user_json LIKE ? ESCAPE '\\'`,
    false,
    `%"id":"${escapedUserIdForJson}"%`,
  );
  await tryDelete('user_alert_channels', 'DELETE FROM user_alert_channels WHERE user_id = ?', false, cleanUserId);
  await tryDelete('cloud_alert_deliveries', 'DELETE FROM cloud_alert_deliveries WHERE user_id = ?', false, cleanUserId);
  await tryDelete('user_broker_purposes', 'DELETE FROM user_broker_purposes WHERE user_id = ?', false, cleanUserId);
  await tryDelete('license_device_leases', 'DELETE FROM license_device_leases WHERE user_id = ?', false, cleanUserId);
  await tryDelete('user_licenses', 'DELETE FROM user_licenses WHERE user_id = ?', false, cleanUserId);
  await tryDelete('license_audit_events', 'DELETE FROM license_audit_events WHERE user_id = ?', false, cleanUserId);
  // Anonymize redeemed keys & billing order PII while preserving statutory accounting rows (GDPR Art. 17)
  await tryDelete(
    'license_keys_anonymize',
    "UPDATE license_keys SET redeemed_by_user_id = NULL, redeemed_by_email = '[deleted]' WHERE redeemed_by_user_id = ?",
    false,
    cleanUserId,
  );
  try {
    await env.DB.prepare(
      "UPDATE billing_orders SET user_id = NULL, user_email = '[deleted]' WHERE user_id = ?",
    )
      .bind(cleanUserId)
      .run();
    clearedScopes.push('billing_orders_anonymize');
  } catch {
    // Fallback for pre-0016 schemas where billing_orders.user_id is NOT NULL
    await tryDelete(
      'billing_orders_anonymize',
      "UPDATE billing_orders SET user_email = '[deleted]' WHERE user_id = ?",
      false,
      cleanUserId,
    );
  }
  if (resolvedEmail) {
    await tryDelete(
      'license_audit_events_email',
      'DELETE FROM license_audit_events WHERE lower(actor_email) = ?',
      false,
      resolvedEmail.toLowerCase(),
    );
    await tryDelete(
      'license_keys_anonymize_email',
      "UPDATE license_keys SET redeemed_by_email = '[deleted]' WHERE lower(redeemed_by_email) = ?",
      false,
      resolvedEmail.toLowerCase(),
    );
  }
  try {
    if (env.USER_ALERT_ENGINE) {
      const stub =
        typeof env.USER_ALERT_ENGINE.getByName === 'function'
          ? env.USER_ALERT_ENGINE.getByName(`user-alerts:${cleanUserId}`)
          : env.USER_ALERT_ENGINE.get(env.USER_ALERT_ENGINE.idFromName(`user-alerts:${cleanUserId}`));
      if (typeof stub.disarm === 'function') {
        await stub.disarm();
      } else {
        await stub.fetch('https://alert-do.internal/disarm', { method: 'POST' });
      }
    }
  } catch {
    // Non-fatal DO disarm cleanup
  }
  const escapeSqlLike = (val: string): string =>
    val.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
  const escapedUserId = escapeSqlLike(cleanUserId);

  await tryDelete('broker_request_votes', 'DELETE FROM broker_request_votes WHERE voter_key = ?', false, `user:${cleanUserId}`);
  await tryDelete(
    'cloud_whale_archive',
    "DELETE FROM cloud_whale_archive WHERE instrument_id LIKE ? ESCAPE '\\'",
    false,
    `user::${escapedUserId}::%`,
  );
  await tryDelete(
    'cloud_footprint_archive',
    "DELETE FROM cloud_footprint_archive WHERE instrument_id LIKE ? ESCAPE '\\'",
    false,
    `user::${escapedUserId}::%`,
  );
  await tryDelete(
    'security_rate_limits',
    "DELETE FROM security_rate_limits WHERE bucket_key LIKE ? ESCAPE '\\'",
    false,
    `%:${escapedUserId}`,
  );
  if (resolvedEmail) {
    await deleteOtpCache(resolvedEmail);
    const escapedEmail = escapeSqlLike(resolvedEmail);
    await tryDelete('email_otps', 'DELETE FROM email_otps WHERE email = ?', false, resolvedEmail);
    await tryDelete(
      'security_rate_limits_email',
      "DELETE FROM security_rate_limits WHERE bucket_key LIKE ? ESCAPE '\\'",
      false,
      `%:${escapedEmail}`,
    );
  }

  if (criticalFailures.length > 0) {
    return {
      ok: false,
      deleted: false,
      userId: cleanUserId,
      clearedScopes,
      error: `Account deletion could not complete cleanly (${criticalFailures.join(', ')}). Please retry.`,
    };
  }

  // All sensitive child data erased cleanly — now revoke all active sessions & delete the user record
  clearExnessDirectCaches(cleanUserId);
  try {
    await revokeAllUserSessions(env, cleanUserId);
  } catch {
    criticalFailures.push('session_revocation');
  }
  await tryDelete('user_refresh_tokens', 'DELETE FROM user_refresh_tokens WHERE user_id = ?', true, cleanUserId);
  if (criticalFailures.length > 0) {
    return {
      ok: false,
      deleted: false,
      userId: cleanUserId,
      clearedScopes,
      error: `Account deletion could not revoke all sessions cleanly (${criticalFailures.join(', ')}). Please retry.`,
    };
  }
  await tryDelete('users', 'DELETE FROM users WHERE id = ?', true, cleanUserId);

  if (criticalFailures.length > 0) {
    return {
      ok: false,
      deleted: false,
      userId: cleanUserId,
      clearedScopes,
      error: `Account deletion could not complete cleanly (${criticalFailures.join(', ')}). Please retry.`,
    };
  }

  return {
    ok: true,
    deleted: true,
    userId: cleanUserId,
    clearedScopes,
  };
}

/**
 * Public web deletion handler so users who already uninstalled the Android app can
 * still permanently delete their Insiderview account & cloud data per Google Play Policy.
 */
export async function deleteAccountByEmailAndPassword(
  env: WorkerEnv,
  rawEmail: string,
  password: string,
): Promise<{ status: number; body: AccountDeletionResult }> {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email) || !password || password.length < 6) {
    return {
      status: 400,
      body: { ok: false, deleted: false, error: 'Enter your registered email and account password.' },
    };
  }

  const user = await env.DB.prepare('SELECT id, email, password_hash FROM users WHERE email = ?')
    .bind(email)
    .first<{ id: string; email: string; password_hash: string }>();

  if (!user) {
    // Run constant-work dummy PBKDF2 check & return generic 401 to prevent email enumeration
    await verifyPassword(password, DUMMY_PBKDF2_HASH);
    return {
      status: 401,
      body: {
        ok: false,
        deleted: false,
        error:
          'Invalid email or password. If you signed up with Google Sign-In, sign in inside the TradingIceberg app and use Menu -> Delete Account.',
      },
    };
  }

  const valid = await verifyPassword(password, user.password_hash);
  if (!valid) {
    return {
      status: 401,
      body: {
        ok: false,
        deleted: false,
        error:
          'Invalid email or password. If you signed up with Google Sign-In, sign in inside the TradingIceberg app and use Menu -> Delete Account.',
      },
    };
  }

  const res = await permanentlyDeleteUserAccount(env, user.id, user.email);
  return { status: res.ok ? 200 : 500, body: res };
}

/**
 * GDPR Art. 20 / India DPDP Data Portability Export (`GET /api/auth/account/export`).
 * Exports user profile, synced entities, masked broker connection metadata, and risk caps.
 * Strictly omits password hashes, refresh token hashes, and encrypted broker secret payloads.
 */
export async function exportUserAccountData(
  env: WorkerEnv,
  userId: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) {
    return { status: 400, body: { ok: false, error: 'Valid userId is required.' } };
  }

  let profile: { id: string; email: string; display_name?: string; created_at_ms?: number } | null = null;
  try {
    profile = await env.DB.prepare('SELECT id, email, display_name, created_at_ms FROM users WHERE id = ? LIMIT 1')
      .bind(cleanUserId)
      .first<{ id: string; email: string; display_name?: string; created_at_ms?: number }>();
  } catch {
    profile = null;
  }

  const safeAll = async <T>(sql: string, ...binds: unknown[]): Promise<T[]> => {
    try {
      const res = await env.DB.prepare(sql).bind(...binds).all<T>();
      return Array.isArray(res.results) ? res.results : [];
    } catch {
      return [];
    }
  };

  const syncEntities = await safeAll<{
    entity_type: string;
    entity_key: string;
    payload_json: string;
    deleted: number;
    updated_at_ms: number;
  }>(
    'SELECT entity_type, entity_key, payload_json, deleted, updated_at_ms FROM sync_entities WHERE user_id = ? ORDER BY updated_at_ms DESC LIMIT 2000',
    cleanUserId,
  );

  const brokerConnections = await safeAll<{
    broker_id: string;
    status: string;
    verified: number;
    is_primary: number;
    connect_mode: string;
    client_label: string;
    connected_at_ms: number;
    updated_at_ms: number;
  }>(
    'SELECT broker_id, status, verified, is_primary, connect_mode, client_label, connected_at_ms, updated_at_ms FROM user_broker_connections WHERE user_id = ?',
    cleanUserId,
  );

  const pushDevices = await safeAll<{ platform: string; updated_at_ms: number }>(
    'SELECT platform, updated_at_ms FROM push_device_tokens WHERE user_id = ?',
    cleanUserId,
  );

  const auditEvents = await safeAll<{
    event_type: string;
    severity: string;
    summary: string;
    created_at_ms: number;
  }>(
    'SELECT event_type, severity, summary, created_at_ms FROM security_audit_logs WHERE user_id = ? ORDER BY created_at_ms DESC LIMIT 200',
    cleanUserId,
  );

  const licenseRow = (
    await safeAll<{
      tier: string;
      status: string;
      source: string;
      max_devices: number;
      started_at_ms: number;
      expires_at_ms: number | null;
      updated_at_ms: number;
    }>(
      'SELECT tier, status, source, max_devices, started_at_ms, expires_at_ms, updated_at_ms FROM user_licenses WHERE user_id = ? LIMIT 1',
      cleanUserId,
    )
  )[0] ?? null;

  const licenseDevices = await safeAll<{
    device_id: string;
    platform: string;
    device_label: string;
    first_seen_at_ms: number;
    last_heartbeat_at_ms: number;
  }>(
    'SELECT device_id, platform, device_label, first_seen_at_ms, last_heartbeat_at_ms FROM license_device_leases WHERE user_id = ? AND revoked_at_ms IS NULL',
    cleanUserId,
  );

  const redeemedKeys = await safeAll<{
    key_prefix: string;
    tier: string;
    duration_days: number | null;
    redeemed_at_ms: number | null;
  }>(
    'SELECT key_prefix, tier, duration_days, redeemed_at_ms FROM license_keys WHERE redeemed_by_user_id = ? ORDER BY redeemed_at_ms DESC LIMIT 50',
    cleanUserId,
  );

  const licenseAuditEvents = await safeAll<{
    event_type: string;
    summary: string;
    created_at_ms: number;
  }>(
    'SELECT event_type, summary, created_at_ms FROM license_audit_events WHERE user_id = ? ORDER BY created_at_ms DESC LIMIT 100',
    cleanUserId,
  );

  const riskCaps =
    (
      await safeAll<{
        enabled: number;
        max_order_notional_inr: number | null;
        max_daily_order_notional_inr: number | null;
        max_daily_orders: number | null;
        max_leverage: number | null;
        kill_switch: number;
        updated_at_ms: number;
      }>(
        'SELECT enabled, max_order_notional_inr, max_daily_order_notional_inr, max_daily_orders, max_leverage, kill_switch, updated_at_ms FROM user_trading_risk_caps WHERE user_id = ? LIMIT 1',
        cleanUserId,
      )
    )[0] ?? null;

  const brokerPurposes = await safeAll<{
    broker_id: string;
    purpose: string;
    updated_at_ms: number;
  }>(
    'SELECT broker_id, purpose, updated_at_ms FROM user_broker_purposes WHERE user_id = ?',
    cleanUserId,
  );

  const billingOrders = await safeAll<{
    id: string;
    invoice_number: string;
    provider: string;
    plan_code: string;
    tier: string;
    currency: string;
    amount_minor: number;
    status: string;
    created_at_ms: number;
    paid_at_ms: number | null;
    refunded_at_ms: number | null;
  }>(
    'SELECT id, invoice_number, provider, plan_code, tier, currency, amount_minor, status, created_at_ms, paid_at_ms, refunded_at_ms FROM billing_orders WHERE user_id = ? ORDER BY created_at_ms DESC LIMIT 100',
    cleanUserId,
  );

  const alertChannels =
    (
      await safeAll<{
        push_enabled: number;
        telegram_enabled: number;
        email_enabled: number;
        webhook_enabled: number;
        updated_at_ms: number;
      }>(
        'SELECT push_enabled, telegram_enabled, email_enabled, webhook_enabled, updated_at_ms FROM user_alert_channels WHERE user_id = ? LIMIT 1',
        cleanUserId,
      )
    )[0] ?? null;

  const mt5Bridge =
    (
      await safeAll<{
        connection_purpose: string;
        ea_version: string | null;
        last_heartbeat_ms: number | null;
        updated_at_ms: number;
      }>(
        'SELECT connection_purpose, ea_version, last_heartbeat_ms, updated_at_ms FROM mt5_bridge_state WHERE user_id = ? LIMIT 1',
        cleanUserId,
      )
    )[0] ?? null;

  const knownDevices = await safeAll<{
    device_id: string;
    device_label: string | null;
    first_seen_at_ms: number;
    last_seen_at_ms: number;
  }>(
    'SELECT device_id, device_label, first_seen_at_ms, last_seen_at_ms FROM user_known_devices WHERE user_id = ? ORDER BY last_seen_at_ms DESC LIMIT 50',
    cleanUserId,
  );

  const aiWallet =
    (
      await safeAll<{
        paid_credits: number;
        updated_at_ms: number;
      }>(
        'SELECT paid_credits, updated_at_ms FROM user_ai_wallet WHERE user_id = ? LIMIT 1',
        cleanUserId,
      )
    )[0] ?? null;

  return {
    status: 200,
    body: {
      ok: true,
      exportedAtIso: new Date().toISOString(),
      account: profile
        ? {
            id: profile.id,
            email: profile.email,
            displayName: profile.display_name || null,
            createdAtMs: Number(profile.created_at_ms) || null,
          }
        : { id: cleanUserId },
      license: licenseRow
        ? {
            tier: licenseRow.tier,
            status: licenseRow.status,
            source: licenseRow.source,
            maxDevices: Math.max(3, Number(licenseRow.max_devices) || 3),
            startedAtMs: Number(licenseRow.started_at_ms) || 0,
            expiresAtMs: licenseRow.expires_at_ms ?? null,
          }
        : { tier: 'FREE', status: 'ACTIVE', source: 'DEFAULT', maxDevices: 3 },
      licenseDevices: licenseDevices.map((d) => ({
        deviceId: d.device_id,
        platform: d.platform,
        deviceLabel: d.device_label,
        firstSeenAtMs: Number(d.first_seen_at_ms) || 0,
        lastHeartbeatAtMs: Number(d.last_heartbeat_at_ms) || 0,
      })),
      redeemedKeys: redeemedKeys.map((k) => ({
        keyPrefix: k.key_prefix,
        tier: k.tier,
        durationDays: k.duration_days ?? null,
        redeemedAtMs: k.redeemed_at_ms ?? null,
      })),
      licenseAuditEvents: licenseAuditEvents.map((ev) => ({
        eventType: ev.event_type,
        summary: ev.summary,
        createdAtMs: Number(ev.created_at_ms) || 0,
      })),
      syncEntities: syncEntities.map((r) => ({
        entityType: r.entity_type,
        entityKey: r.entity_key,
        deleted: Boolean(r.deleted),
        updatedAtMs: Number(r.updated_at_ms) || 0,
        payload: (() => {
          try {
            return JSON.parse(r.payload_json);
          } catch {
            return {};
          }
        })(),
      })),
      brokerConnections: brokerConnections.map((b) => ({
        brokerId: b.broker_id,
        status: b.status,
        verified: Boolean(b.verified),
        isPrimary: Boolean(b.is_primary),
        connectMode: b.connect_mode,
        clientLabel: b.client_label,
        connectedAtMs: Number(b.connected_at_ms) || null,
        updatedAtMs: Number(b.updated_at_ms) || null,
      })),
      pushDevicesCount: pushDevices.length,
      riskCaps: riskCaps
        ? {
            enabled: Boolean(riskCaps.enabled),
            maxOrderNotionalInr: riskCaps.max_order_notional_inr ?? null,
            maxDailyOrderNotionalInr: riskCaps.max_daily_order_notional_inr ?? null,
            maxDailyOrders: riskCaps.max_daily_orders ?? null,
            maxLeverage: riskCaps.max_leverage ?? null,
            killSwitch: Boolean(riskCaps.kill_switch),
            updatedAtMs: Number(riskCaps.updated_at_ms) || null,
          }
        : null,
      brokerPurposes: brokerPurposes.map((p) => ({
        brokerId: p.broker_id,
        purpose: p.purpose,
        updatedAtMs: Number(p.updated_at_ms) || null,
      })),
      billingOrders: billingOrders.map((o) => ({
        id: o.id,
        invoiceNumber: o.invoice_number,
        provider: o.provider,
        planCode: o.plan_code,
        tier: o.tier,
        currency: o.currency,
        amountMinor: Number(o.amount_minor) || 0,
        status: o.status,
        createdAtMs: Number(o.created_at_ms) || 0,
        paidAtMs: o.paid_at_ms ?? null,
        refundedAtMs: o.refunded_at_ms ?? null,
      })),
      alertChannels: alertChannels
        ? {
            pushEnabled: Boolean(alertChannels.push_enabled),
            telegramEnabled: Boolean(alertChannels.telegram_enabled),
            emailEnabled: Boolean(alertChannels.email_enabled),
            webhookEnabled: Boolean(alertChannels.webhook_enabled),
            updatedAtMs: Number(alertChannels.updated_at_ms) || null,
          }
        : null,
      mt5Bridge: mt5Bridge
        ? {
            connectionPurpose: mt5Bridge.connection_purpose,
            eaVersion: mt5Bridge.ea_version ?? null,
            lastHeartbeatMs: mt5Bridge.last_heartbeat_ms ?? null,
            updatedAtMs: Number(mt5Bridge.updated_at_ms) || null,
          }
        : null,
      knownDevices: knownDevices.map((d) => ({
        deviceId: d.device_id,
        deviceLabel: d.device_label ?? null,
        firstSeenAtMs: Number(d.first_seen_at_ms) || 0,
        lastSeenAtMs: Number(d.last_seen_at_ms) || 0,
      })),
      aiWallet: aiWallet
        ? {
            paidCredits: Number(aiWallet.paid_credits) || 0,
            updatedAtMs: Number(aiWallet.updated_at_ms) || null,
          }
        : null,
      recentSecurityAuditEvents: auditEvents,
    },
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeSafeHttpOrigin(rawOrigin: string): string {
  try {
    const parsed = new URL(String(rawOrigin || '').trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.origin;
    }
  } catch {
    // Fallback below
  }
  return 'https://tradingiceberg-cloud-sync.tradingiceberg.workers.dev';
}

function wrapLegalHtml(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)} — TradingIceberg</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0B0F19; color: #E2E8F0; line-height: 1.65; }
    main { max-width: 760px; margin: 0 auto; padding: 28px 18px 56px; }
    .badge { display: inline-block; padding: 3px 9px; border-radius: 999px; background: rgba(41,98,255,0.18); color: #60A5FA; font-size: 11px; font-weight: 800; letter-spacing: 0.04em; text-transform: uppercase; }
    h1 { font-size: 26px; margin: 10px 0 6px; color: #F8FAFC; }
    h2 { font-size: 17px; margin: 24px 0 8px; color: #F8FAFC; border-bottom: 1px solid #1E293B; padding-bottom: 6px; }
    p, li { color: #CBD5E1; font-size: 14px; }
    ul { padding-left: 20px; }
    .card { background: #111827; border: 1px solid #1F2937; border-radius: 12px; padding: 16px; margin: 16px 0; }
    .warn { background: rgba(245,158,11,0.12); border: 1px solid rgba(245,158,11,0.35); color: #FCD34D; }
    .danger { background: rgba(239,68,68,0.12); border: 1px solid rgba(239,68,68,0.4); }
    a { color: #60A5FA; }
    label { display: block; font-size: 12px; font-weight: 700; color: #94A3B8; margin: 10px 0 4px; }
    input { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 8px; border: 1px solid #334155; background: #0F172A; color: #F8FAFC; font-size: 14px; }
    button { margin-top: 14px; padding: 11px 16px; border-radius: 9px; border: none; background: #DC2626; color: #FFFFFF; font-size: 14px; font-weight: 800; cursor: pointer; width: 100%; }
    button:disabled { opacity: 0.6; cursor: wait; }
    .nav { display: flex; gap: 14px; flex-wrap: wrap; margin-top: 28px; padding-top: 16px; border-top: 1px solid #1E293B; font-size: 13px; }
  </style>
</head>
<body>
  <main>
    <span class="badge">TradingIceberg Platform · Legal &amp; Data Safety</span>
    <h1>${escapeHtml(title)}</h1>
    ${bodyHtml}
    <nav class="nav">
      <a href="/privacy">Privacy Policy</a>
      <a href="/terms">Terms &amp; Financial Disclaimer</a>
      <a href="/refund">Refund &amp; Cancellation Policy</a>
      <a href="/account-delete">Delete Account &amp; Data</a>
    </nav>
  </main>
</body>
</html>`;
}

export function renderPrivacyPolicyHtml(workerOrigin: string): string {
  const origin = escapeHtml(sanitizeSafeHttpOrigin(workerOrigin));
  return wrapLegalHtml(
    'Privacy Policy',
    `<p>Effective Date: December 29, 2026 · Version 2026-12-v1 · Applies to TradingIceberg Desktop, TradingIceberg Web, and TradingIceberg Mobile (Android).</p>
    <div class="card">
      <strong>Summary:</strong> We collect only the minimum data needed to authenticate your account, sync your charts/alerts across your own devices, process commercial plan upgrades, and securely store optional broker API connections you explicitly configure. We <strong>never sell</strong> your personal data or share it with third-party advertisers.
    </div>
    <h2>1. Data We Collect</h2>
    <ul>
      <li><strong>Account Information:</strong> Email address, display name, and salted PBKDF2-SHA256 password hash (or Google OAuth subject verification), plus transactional OTP/receipt email delivery via Resend.</li>
      <li><strong>User Workspace Data:</strong> Watchlists, chart drawings, indicator layouts, price alerts, and simulated paper-trading balances/positions synced across your devices.</li>
      <li><strong>Optional Bring-Your-Own (BYO) Broker Connections:</strong> If you manually connect your own broker or exchange API (FYERS, Dhan, Zerodha, Upstox, Angel One, Motilal Oswal, Groww, Samco, 5paisa, Sahi, CoinDCX, Delta Exchange, Binance Read-Only API Key, cTrader Open API, or MetaTrader 5 Bridge), credentials/tokens are encrypted at rest with <strong>Windows DPAPI</strong> locally on Desktop and <strong>AES-256-GCM</strong> (per-user HKDF keys) in our Cloud Vault, and are used strictly for your own market data or explicitly authorized order execution requests.</li>
      <li><strong>Commercial Billing &amp; Licensing Records:</strong> Plan upgrades are processed by <strong>Razorpay (INR)</strong> or <strong>Stripe (USD)</strong>. TradingIceberg never receives or stores card numbers, CVVs, or UPI PINs; we store only order IDs, invoice numbers, plan tier/expiry metadata, and bound device seat leases.</li>
      <li><strong>Optional AI Market-Tape &amp; Voice Processing:</strong> When you invoke TradingIceberg AI Analyst or Voice Talk, sanitized market-tape summaries or voice audio clips are processed ephemerally via Cloudflare Workers AI (LLM / Whisper) and are never used to train models or persisted beyond quota counters.</li>
      <li><strong>Security Audit Logs, Push Tokens &amp; Crash Diagnostics:</strong> Tamper-evident security audit logs (login devices, risk-cap changes, broker connect/order summaries), optional Firebase Cloud Messaging (FCM) device token (for background price alerts), and PII-scrubbed startup/crash metrics (no passwords, JWTs, emails, or API keys are ever logged).</li>
    </ul>
    <h2>2. Encryption &amp; Security</h2>
    <p>All traffic uses HTTPS/TLS encryption in transit. Cloud sync sessions use short-lived HS256 JWTs with rotating refresh tokens, Android local backups are disabled (<code>allowBackup=false</code>), Desktop secrets use Windows DPAPI with user-only ACLs, and Cloud broker vaults use per-user AES-256-GCM encryption.</p>
    <h2>3. Data Retention, Portability Export &amp; Permanent Account Deletion</h2>
    <p>Crash diagnostics are pruned automatically after 14 days. Under GDPR and India&apos;s DPDP Act, you may export your cloud data via <code>GET ${origin}/api/auth/account/export</code> (authenticated) or permanently delete your account and all cloud-synced data at any time (statutory billing accounting rows are anonymized per GDPR Art. 17):</p>
    <ul>
      <li><strong>In-App (Android / Web / Desktop):</strong> Open <em>Menu -&gt; Legal &amp; Account -&gt; Delete Account &amp; Cloud Data</em>.</li>
      <li><strong>Web Portal (even after uninstalling the app):</strong> Visit <a href="${origin}/account-delete">${origin}/account-delete</a>.</li>
    </ul>
    <h2>4. Grievance Officer &amp; Contact (India DPDP Act §13)</h2>
    <p>Privacy, data portability, or grievance requests: <a href="mailto:support@tradingiceberg.com">support@tradingiceberg.com</a> · Billing: <a href="mailto:billing@tradingiceberg.com">billing@tradingiceberg.com</a> · DPDP Grievance Officer: <a href="mailto:grievance@tradingiceberg.com">grievance@tradingiceberg.com</a> (response SLA within 7 business days).</p>`,
  );
}

export function renderTermsAndDisclaimerHtml(): string {
  return wrapLegalHtml(
    'Terms of Service & Financial Disclaimer',
    `<p>Effective Date: December 29, 2026 · Version 2026-12-v1</p>
    <div class="card warn">
      <strong>IMPORTANT SEBI &amp; GLOBAL FINANCIAL NON-ADVISORY DISCLAIMER:</strong><br/>
      TradingIceberg is independent technical charting, orderflow visualization, scanner, option-chain analytics, and workflow software provided strictly for informational, analytical, and educational purposes.
      TradingIceberg is <strong>NOT</strong> a SEBI-registered investment advisor, research analyst, portfolio manager, stock exchange, or stock broker. Nothing inside TradingIceberg (including charts, indicators, scanners, Footprint/Heatmap visuals, backtests, or AI commentary) constitutes investment advice, trade recommendations, signals, or guaranteed returns. Hypothetical, backtested, or simulated results do not guarantee future performance.
    </div>
    <h2>1. Strict Bring-Your-Own-Broker (BYO) Data &amp; Simulation Mode</h2>
    <p>TradingIceberg operates in strict <strong>BYO-Broker mode</strong> and does <strong>not</strong> sell, sublicense, or redistribute live third-party exchange feeds. When no personal broker or Read-Only API key is connected, TradingIceberg may run in <strong>Simulation Mode</strong> using 100% locally synthesized mathematical price data clearly badged as simulated. Live market data streams exclusively from personal brokerage or exchange accounts you explicitly authorize (e.g. FYERS, Dhan, Zerodha, Upstox, Angel One, Motilal Oswal, Groww, Samco, 5paisa, Sahi, CoinDCX, Delta Exchange, Binance Read-Only API Key, cTrader Open API, or MetaTrader 5 EA Bridge).</p>
    <h2>2. Simulated Paper Trading &amp; Optional BYO Live Execution</h2>
    <p>All paper trading wallets (NSE INR, Exness USD, CoinDCX INR, Binance USD) provide <strong>100% simulated Paper Trading</strong> using virtual funds only and mathematical fee/slippage models that may differ from live exchange fills (Google Play Android builds support simulated Paper Trading and BYO read-only market-data connectivity only). Where optional BYO live order routing is enabled on Desktop, Web, or Direct APK, all real-money orders are initiated solely by you via your own broker/exchange credentials and you bear 100% of market, leverage, margin, and liquidation risk.</p>
    <h2>3. Broker API Compliance &amp; Key Safety</h2>
    <p>You are solely responsible for complying with your broker&apos;s and exchange&apos;s API terms of service, regional eligibility rules, and credential security. For crypto market data (such as Binance Read-Only API keys), enable <strong>Reading ONLY</strong> and keep Trading and Withdrawals strictly disabled. You may disconnect and wipe any stored credentials at any time.</p>
    <h2>4. Commercial Licenses, Device Seats &amp; Billing</h2>
    <p>Paid subscriptions and license passes (Lite, Pro, and legacy Institutional/Lifetime passes) bind directly to your verified TradingIceberg account email and sync across Desktop, Web, and Android Mobile subject to your plan&apos;s concurrent device seat limit (with 72-hour offline grace verification). Account sharing, seat circumvention, automated scraping, or commercial redistribution of exchange data without proper exchange licensing is strictly prohibited. Billing refunds and cancellations are governed by our <a href="/refund">Refund &amp; Cancellation Policy</a>.</p>
    <h2>5. Limitation of Liability &amp; Uptime</h2>
    <p>TradingIceberg is provided &ldquo;AS IS&rdquo; without warranties of uninterrupted uptime or zero-latency execution during extreme market volatility, exchange outages, or broker API failures. To the maximum extent permitted by applicable law, TradingIceberg&apos;s aggregate liability shall not exceed the subscription fees paid by you in the preceding 3 months.</p>`,
  );
}

export function renderRefundPolicyHtml(): string {
  return wrapLegalHtml(
    'Refund & Cancellation Policy',
    `<p>Effective Date: December 29, 2026 · Version 2026-12-v1</p>
    <div class="card">
      <strong>Fair Commercial Guarantee:</strong> TradingIceberg offers a free tier and zero-cost Simulation Mode so you can evaluate charting, Footprint, Heatmap, and workspace workflows before upgrading. Paid upgrades via <strong>Razorpay (INR)</strong> and <strong>Stripe (USD)</strong> are covered by our transparent 7-day refund policy below.
    </div>
    <h2>1. 7-Day Refund Eligibility</h2>
    <ul>
      <li><strong>Eligible Purchases:</strong> First-time paid upgrades (Lite Monthly/Yearly, Pro Monthly/Yearly, or legacy passes) purchased directly through TradingIceberg&apos;s Razorpay or Stripe checkout are eligible for a full refund within <strong>7 calendar days</strong> of the payment date if the software does not meet your expectations or if you experience an unresolved technical issue preventing core use.</li>
      <li><strong>Duplicate or Accidental Charges:</strong> Verified duplicate charges or billing errors are refunded 100% regardless of plan tier.</li>
      <li><strong>Non-Eligible Cases:</strong> Requests submitted after 7 calendar days of purchase, accounts suspended for Terms of Service abuse or seat-sharing fraud, or repeated refund cycling across the same account/payment method are not eligible.</li>
    </ul>
    <h2>2. How to Request a Refund</h2>
    <p>Email <a href="mailto:billing@tradingiceberg.com">billing@tradingiceberg.com</a> (or <a href="mailto:support@tradingiceberg.com">support@tradingiceberg.com</a>) from your registered TradingIceberg account email with:</p>
    <ul>
      <li>Your TradingIceberg Invoice Number (e.g. <code>INV-YYYYMM-XXXXXXXXXX</code>, visible in <em>License &amp; Plan -&gt; Orders &amp; Invoices</em>).</li>
      <li>Payment gateway used (Razorpay UPI/Card or Stripe) and brief reason for the request.</li>
    </ul>
    <h2>3. Processing Timeline &amp; Entitlement Revocation</h2>
    <ul>
      <li><strong>Review SLA:</strong> Refund requests are reviewed within 2 business days.</li>
      <li><strong>Payout Timeline:</strong> Once approved, refunds are initiated immediately via Razorpay or Stripe to your original payment method and typically settle within <strong>5–7 business days</strong> depending on your bank or card issuer.</li>
      <li><strong>Automatic License Adjustment:</strong> Upon refund completion (or payment dispute/chargeback), the refunded order&apos;s plan duration is automatically deducted from your account entitlement (reverting to remaining non-refunded days or the Free tier, and releasing excess device seats).</li>
    </ul>
    <h2>4. Plan Cancellations</h2>
    <p>TradingIceberg checkout passes grant fixed-duration entitlements (30-day Monthly, 365-day Yearly, or perpetual Lifetime) with no hidden lock-in contracts. If you enabled any recurring billing mandate, you may cancel anytime prior to renewal to stop future charges while retaining access until the end of your paid period.</p>`,
  );
}

export function renderWebAccountDeletionHtml(_workerOrigin: string): string {
  return wrapLegalHtml(
    'Delete Account & Cloud Data',
    `<p>Use this page to permanently delete your TradingIceberg account and erase all associated cloud data (synced charts, drawings, indicators, alerts, paper-trading records, FCM push tokens, and encrypted broker connections).</p>
    <div class="card">
      <strong>Fastest Method (In-App):</strong> Open <em>TradingIceberg Mobile -&gt; Menu -&gt; Delete Account &amp; Cloud Data</em>. Works for both Email/Password and Google Sign-In accounts immediately.
    </div>
    <div class="card danger">
      <strong>Web Account Deletion (Email &amp; Password Accounts):</strong>
      <form id="delForm">
        <label for="email">Registered Email Address</label>
        <input id="email" name="email" type="email" required autocomplete="email" placeholder="you@example.com" />
        <label for="password">Account Password</label>
        <input id="password" name="password" type="password" required autocomplete="current-password" placeholder="Enter your password" />
        <label for="confirm">Type <code>DELETE</code> to confirm permanent erasure</label>
        <input id="confirm" name="confirm" type="text" required placeholder="DELETE" />
        <button id="submitBtn" type="submit">Permanently Delete My Account &amp; Data</button>
      </form>
      <p id="statusMsg" style="margin-top:12px;font-weight:700;"></p>
    </div>
    <script>
      const form = document.getElementById('delForm');
      const btn = document.getElementById('submitBtn');
      const msg = document.getElementById('statusMsg');
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const email = document.getElementById('email').value.trim();
        const password = document.getElementById('password').value;
        const confirm = document.getElementById('confirm').value.trim().toUpperCase();
        if (confirm !== 'DELETE') {
          msg.style.color = '#F87171';
          msg.textContent = 'Please type DELETE exactly to confirm permanent account deletion.';
          return;
        }
        btn.disabled = true;
        msg.style.color = '#93C5FD';
        msg.textContent = 'Deleting account and erasing all cloud records...';
        try {
          const r = await fetch('/api/auth/account/delete-by-credentials', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password, confirmText: 'DELETE' }),
          });
          const data = await r.json();
          if (r.ok && data.ok) {
            msg.style.color = '#34D399';
            msg.textContent = 'Account permanently deleted. All synced cloud data, alerts, push tokens, and broker connections have been erased.';
            form.reset();
          } else {
            msg.style.color = '#F87171';
            msg.textContent = data.error || 'Unable to delete account.';
          }
        } catch (err) {
          msg.style.color = '#F87171';
          msg.textContent = 'Network error. Please try again.';
        } finally {
          btn.disabled = false;
        }
      });
    </script>`,
  );
}
