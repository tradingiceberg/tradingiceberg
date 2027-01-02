import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import {
  checkBrokerSlotAvailable,
  getEffectiveUserEntitlement,
  getTierFeatureMap,
  getUserLicenseStatus,
  isValidLicenseKeyFormat,
  signLicenseLeaseToken,
  verifyLicenseLeaseToken,
} from '../../cloudflare/worker/src/commercialLicensing';
import {
  exportUserAccountData,
  permanentlyDeleteUserAccount,
} from '../../cloudflare/worker/src/accountCompliance';
import { signJwt } from '../../cloudflare/worker/src/auth';
import type { D1DatabaseLike, WorkerEnv } from '../../cloudflare/worker/src/types';
import { CommercialLicenseManager, sharedLicenseManager } from '../services/licenseManager';
import {
  formatLicenseKeyDraft,
  getMultiChartPaneCountForLayout,
  isValidLicenseKeyClientFormat,
} from '../services/licensePolicy';
import { setSimulationModeActive } from '../services/simulationFeedEngine';
import { enterSimulationMode, exitSimulationMode } from '../services/simulationModeController';
import { enforceLicenseEntitlementsOnWorkspace } from '../services/licenseWorkspaceGuard';
import { LicenseManagerModal } from '../components/settings/LicenseManagerModal';
import { ScannerWorkspace } from '../components/scanner/ScannerWorkspace';
import { InsiderPulsePanel } from '../components/pulse/InsiderPulsePanel';
import { useAppStore } from '../store/useAppStore';

// In-memory D1 mock supporting users, security tables, and all 4 commercial licensing tables
function createInMemoryLicensingDb(): {
  db: D1DatabaseLike;
  tables: {
    users: Map<string, Record<string, unknown>>;
    user_licenses: Map<string, Record<string, unknown>>;
    license_keys: Map<string, Record<string, unknown>>;
    license_device_leases: Map<string, Record<string, unknown>>;
    license_audit_events: Array<Record<string, unknown>>;
  };
} {
  const users = new Map<string, Record<string, unknown>>();
  const user_licenses = new Map<string, Record<string, unknown>>();
  const license_keys = new Map<string, Record<string, unknown>>();
  const license_device_leases = new Map<string, Record<string, unknown>>();
  const license_audit_events: Array<Record<string, unknown>> = [];

  const execSql = (sql: string, binds: unknown[]) => {
    const q = sql.replace(/\s+/g, ' ').trim();

    if (/^CREATE TABLE|^CREATE INDEX|^ALTER TABLE/i.test(q)) {
      return { rows: [], changes: 0 };
    }

    // Security tables (no-op / always allowed in unit tests)
    if (
      q.includes('user_security_state') ||
      q.includes('revoked_jwt_ids') ||
      q.includes('security_rate_limits') ||
      q.includes('security_audit_events')
    ) {
      return { rows: [], changes: 1 };
    }

    // users lookup by email or id
    if (/^SELECT .* FROM users WHERE lower\(email\) = \?/i.test(q)) {
      const target = String(binds[0] || '').toLowerCase();
      for (const u of users.values()) {
        if (String(u.email || '').toLowerCase() === target) {
          return { rows: [u], changes: 0 };
        }
      }
      return { rows: [], changes: 0 };
    }
    if (/^SELECT .* FROM users WHERE id = \?/i.test(q)) {
      const u = users.get(String(binds[0] || ''));
      return { rows: u ? [u] : [], changes: 0 };
    }
    if (/^DELETE FROM users WHERE id = \?/i.test(q)) {
      const existed = users.delete(String(binds[0] || ''));
      return { rows: [], changes: existed ? 1 : 0 };
    }

    // user_licenses SELECT / DELETE
    if (/^SELECT .* FROM user_licenses WHERE user_id = \?/i.test(q)) {
      const uid = String(binds[0] || '');
      const row = user_licenses.get(uid);
      return { rows: row ? [row] : [], changes: 0 };
    }
    if (/^DELETE FROM user_licenses WHERE user_id = \?/i.test(q)) {
      const existed = user_licenses.delete(String(binds[0] || ''));
      return { rows: [], changes: existed ? 1 : 0 };
    }

    // user_licenses INSERT ... ON CONFLICT
    if (/^INSERT INTO user_licenses/i.test(q)) {
      const isAdminGrant = q.includes("'ADMIN_GRANT'");
      const uid = String(binds[0]);
      if (isAdminGrant) {
        const rec = {
          user_id: uid,
          tier: binds[1],
          status: 'ACTIVE',
          source: 'ADMIN_GRANT',
          max_devices: binds[2],
          started_at_ms: binds[3],
          expires_at_ms: binds[4],
          last_key_id: null,
          notes: binds[5],
          updated_at_ms: binds[6],
        };
        user_licenses.set(uid, rec);
      } else {
        const rec = {
          user_id: uid,
          tier: binds[1],
          status: 'ACTIVE',
          source: 'LICENSE_KEY',
          max_devices: binds[2],
          started_at_ms: binds[3],
          expires_at_ms: binds[4],
          last_key_id: binds[5],
          notes: binds[6],
          updated_at_ms: binds[7],
        };
        user_licenses.set(uid, rec);
      }
      return { rows: [], changes: 1 };
    }

    // user_licenses UPDATE (scoped key revocation)
    if (/^UPDATE user_licenses SET status = 'REVOKED'/i.test(q)) {
      const uid = String(binds[2]);
      const keyId = binds.length >= 4 ? String(binds[3]) : null;
      const cur = user_licenses.get(uid);
      if (cur && (!keyId || (cur.source === 'LICENSE_KEY' && cur.last_key_id === keyId))) {
        user_licenses.set(uid, {
          ...cur,
          status: 'REVOKED',
          tier: 'FREE',
          max_devices: 1,
          expires_at_ms: null,
          notes: binds[0],
          updated_at_ms: binds[1],
        });
        return { rows: [], changes: 1 };
      }
      return { rows: [], changes: 0 };
    }

    // license_keys INSERT
    if (/^INSERT INTO license_keys/i.test(q)) {
      const id = String(binds[0]);
      license_keys.set(id, {
        id,
        key_hash: binds[1],
        key_prefix: binds[2],
        tier: binds[3],
        duration_days: binds[4],
        max_devices: binds[5],
        status: 'UNUSED',
        batch_label: binds[6],
        issued_by_user_id: binds[7],
        issued_by_email: binds[8],
        redeemed_by_user_id: null,
        redeemed_by_email: null,
        redeemed_at_ms: null,
        valid_until_ms: binds[9],
        revoked_at_ms: null,
        revoke_reason: null,
        created_at_ms: binds[10],
      });
      return { rows: [], changes: 1 };
    }

    // license_keys summary GROUP BY
    if (/^SELECT status, COUNT\(\*\) AS cnt FROM license_keys/i.test(q)) {
      let rows = Array.from(license_keys.values());
      if (q.includes('batch_label = ?')) {
        rows = rows.filter((r) => r.batch_label === binds[0]);
      }
      const counts = new Map<string, number>();
      for (const r of rows) {
        const st = String(r.status || 'UNUSED');
        counts.set(st, (counts.get(st) ?? 0) + 1);
      }
      return {
        rows: Array.from(counts.entries()).map(([status, cnt]) => ({ status, cnt })),
        changes: 0,
      };
    }

    // license_keys SELECT by hash
    if (/^SELECT .* FROM license_keys WHERE key_hash = \?/i.test(q)) {
      const h = String(binds[0]);
      for (const k of license_keys.values()) {
        if (k.key_hash === h) return { rows: [k], changes: 0 };
      }
      return { rows: [], changes: 0 };
    }

    // license_keys SELECT by id
    if (/^SELECT .* FROM license_keys WHERE id = \?/i.test(q)) {
      const row = license_keys.get(String(binds[0]));
      return { rows: row ? [row] : [], changes: 0 };
    }

    // license_keys SELECT by redeemed_by_user_id (GDPR export)
    if (/^SELECT .* FROM license_keys WHERE redeemed_by_user_id = \?/i.test(q)) {
      const uid = String(binds[0]);
      const rows = Array.from(license_keys.values()).filter((r) => r.redeemed_by_user_id === uid);
      return { rows, changes: 0 };
    }

    // license_keys LIST
    if (/^SELECT .* FROM license_keys/i.test(q)) {
      let rows = Array.from(license_keys.values());
      if (q.includes('status = ?')) {
        rows = rows.filter((r) => r.status === binds[0]);
      }
      rows.sort((a, b) => Number(b.created_at_ms) - Number(a.created_at_ms));
      return { rows, changes: 0 };
    }

    // license_keys atomic claim
    if (/^UPDATE license_keys SET status = 'REDEEMED'/i.test(q)) {
      const id = String(binds[3]);
      const row = license_keys.get(id);
      if (!row || row.status !== 'UNUSED' || row.revoked_at_ms !== null || row.redeemed_at_ms !== null) {
        return { rows: [], changes: 0 };
      }
      license_keys.set(id, {
        ...row,
        status: 'REDEEMED',
        redeemed_by_user_id: binds[0],
        redeemed_by_email: binds[1],
        redeemed_at_ms: binds[2],
      });
      return { rows: [], changes: 1 };
    }

    // license_keys anonymize on GDPR erasure
    if (/^UPDATE license_keys SET .*redeemed_by_email = '\[deleted\]'/i.test(q)) {
      const target = String(binds[0]).toLowerCase();
      let changes = 0;
      for (const [id, row] of license_keys.entries()) {
        if (
          row.redeemed_by_user_id === binds[0] ||
          String(row.redeemed_by_email || '').toLowerCase() === target
        ) {
          license_keys.set(id, { ...row, redeemed_by_email: '[deleted]', redeemed_by_user_id: null });
          changes += 1;
        }
      }
      return { rows: [], changes };
    }

    // license_keys revoke
    if (/^UPDATE license_keys SET status = 'REVOKED'/i.test(q)) {
      const id = String(binds[2]);
      const row = license_keys.get(id);
      if (!row || row.status === 'REVOKED') return { rows: [], changes: 0 };
      license_keys.set(id, {
        ...row,
        status: 'REVOKED',
        revoked_at_ms: binds[0],
        revoke_reason: binds[1],
      });
      return { rows: [], changes: 1 };
    }

    // license_device_leases SELECT active or all for user
    if (/^SELECT .* FROM license_device_leases WHERE user_id = \? AND revoked_at_ms IS NULL/i.test(q)) {
      const uid = String(binds[0]);
      const cutoff = binds.length >= 2 ? Number(binds[1]) : 0;
      const rows = Array.from(license_device_leases.values())
        .filter((r) => r.user_id === uid && r.revoked_at_ms === null && Number(r.last_heartbeat_at_ms) >= cutoff)
        .sort((a, b) => Number(b.last_heartbeat_at_ms) - Number(a.last_heartbeat_at_ms));
      return { rows, changes: 0 };
    }
    if (/^SELECT .* FROM license_device_leases WHERE user_id = \?/i.test(q)) {
      const uid = String(binds[0]);
      const rows = Array.from(license_device_leases.values()).filter((r) => r.user_id === uid);
      return { rows, changes: 0 };
    }
    if (/^DELETE FROM license_device_leases WHERE user_id = \?/i.test(q)) {
      const uid = String(binds[0]);
      let changes = 0;
      for (const [key, r] of license_device_leases.entries()) {
        if (r.user_id === uid) {
          license_device_leases.delete(key);
          changes += 1;
        }
      }
      return { rows: [], changes };
    }

    // license_device_leases INSERT ON CONFLICT
    if (/^INSERT INTO license_device_leases/i.test(q)) {
      const uid = String(binds[0]);
      const did = String(binds[1]);
      const key = `${uid}::${did}`;
      const prev = license_device_leases.get(key);
      license_device_leases.set(key, {
        user_id: uid,
        device_id: did,
        platform: binds[2],
        device_label: binds[3],
        app_version: binds[4],
        first_seen_at_ms: prev ? prev.first_seen_at_ms : binds[5],
        last_heartbeat_at_ms: binds[6],
        revoked_at_ms: null,
      });
      return { rows: [], changes: 1 };
    }

    // license_device_leases UPDATE heartbeat (non-resurrecting: requires revoked_at_ms IS NULL)
    if (/^UPDATE license_device_leases SET platform = \?/i.test(q)) {
      const key = `${String(binds[4])}::${String(binds[5])}`;
      const prev = license_device_leases.get(key);
      if (prev && prev.revoked_at_ms === null) {
        license_device_leases.set(key, {
          ...prev,
          platform: binds[0],
          device_label: binds[1],
          app_version: binds[2],
          last_heartbeat_at_ms: binds[3],
          revoked_at_ms: null,
        });
        return { rows: [], changes: 1 };
      }
      return { rows: [], changes: 0 };
    }

    // license_device_leases UPDATE revoke (single device OR all devices for user)
    if (/^UPDATE license_device_leases SET revoked_at_ms = \?/i.test(q)) {
      const revokedAt = binds[0];
      const uid = String(binds[1]);
      if (q.includes('device_id = ?')) {
        const key = `${uid}::${String(binds[2])}`;
        const prev = license_device_leases.get(key);
        if (prev && prev.revoked_at_ms === null) {
          license_device_leases.set(key, { ...prev, revoked_at_ms: revokedAt });
          return { rows: [], changes: 1 };
        }
        return { rows: [], changes: 0 };
      }
      let changes = 0;
      for (const [key, r] of license_device_leases.entries()) {
        if (r.user_id === uid && r.revoked_at_ms === null) {
          license_device_leases.set(key, { ...r, revoked_at_ms: revokedAt });
          changes += 1;
        }
      }
      return { rows: [], changes };
    }

    // license_audit_events INSERT / SELECT / DELETE
    if (/^INSERT INTO license_audit_events/i.test(q)) {
      license_audit_events.push({
        id: binds[0],
        user_id: binds[1],
        actor_email: binds[2],
        event_type: binds[3],
        summary: binds[4],
        metadata_json: binds[5],
        created_at_ms: binds[6],
      });
      return { rows: [], changes: 1 };
    }
    if (/^SELECT .* FROM license_audit_events WHERE user_id = \?/i.test(q)) {
      const uid = String(binds[0]);
      return { rows: license_audit_events.filter((e) => e.user_id === uid), changes: 0 };
    }
    if (/^DELETE FROM license_audit_events WHERE user_id = \?/i.test(q)) {
      const uid = String(binds[0]);
      const before = license_audit_events.length;
      for (let i = license_audit_events.length - 1; i >= 0; i -= 1) {
        if (license_audit_events[i].user_id === uid) {
          license_audit_events.splice(i, 1);
        }
      }
      return { rows: [], changes: before - license_audit_events.length };
    }

    return { rows: [], changes: 0 };
  };

  const db: D1DatabaseLike = {
    prepare(query: string) {
      let bound: unknown[] = [];
      const stmt = {
        bind(...values: unknown[]) {
          bound = values;
          return stmt;
        },
        async first<T = Record<string, unknown>>() {
          const out = execSql(query, bound);
          return (out.rows[0] as T) ?? null;
        },
        async all<T = Record<string, unknown>>() {
          const out = execSql(query, bound);
          return { results: out.rows as T[], success: true };
        },
        async run() {
          const out = execSql(query, bound);
          return { success: true, meta: { changes: out.changes } };
        },
      };
      return stmt;
    },
    async batch<T = unknown>(stmts: Parameters<D1DatabaseLike['batch']>[0]): Promise<T[]> {
      return (await Promise.all(stmts.map((s) => s.run()))) as unknown as T[];
    },
  };

  return {
    db,
    tables: { users, user_licenses, license_keys, license_device_leases, license_audit_events },
  };
}

describe('Phase 3 — Bookmap-Style Commercial Hybrid Licensing System', () => {
  const JWT_SECRET = 'test-commercial-licensing-secret-32chars-minimum';
  const VAULT_SECRET = 'test-commercial-vault-signing-secret-32chars';

  beforeEach(() => {
    setSimulationModeActive(false);
    sharedLicenseManager.reset();
    sharedLicenseManager.setEnforcementModeForTests('permissive');
    useAppStore.getState().closeLicenseModal();
  });

  afterEach(() => {
    cleanup();
    setSimulationModeActive(false);
    sharedLicenseManager.reset();
    sharedLicenseManager.setEnforcementModeForTests(null);
    useAppStore.getState().closeLicenseModal();
    vi.restoreAllMocks();
  });

  it('Worker End-to-End: Admin Key Studio, SHA-256 single-use redemption, stacking, tier protection, revocation & direct grant', async () => {
    const { db, tables } = createInMemoryLicensingDb();
    tables.users.set('u-admin', { id: 'u-admin', email: 'founder@insiderview.in', display_name: 'Founder' });
    tables.users.set('u-trader', { id: 'u-trader', email: 'trader@example.com', display_name: 'Trader One' });
    tables.users.set('u-vip', { id: 'u-vip', email: 'vip@example.com', display_name: 'VIP Trader' });

    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET,
      VAULT_MASTER_KEY: VAULT_SECRET,
      JWT_ISSUER: 'insiderview-test',
      ADMIN_USER_EMAILS: 'founder@insiderview.in',
    };

    const adminToken = await signJwt(
      { sub: 'u-admin', email: 'founder@insiderview.in', name: 'Founder', iss: 'insiderview-test', tv: 1 },
      JWT_SECRET,
      3600,
    );
    const traderToken = await signJwt(
      { sub: 'u-trader', email: 'trader@example.com', name: 'Trader One', iss: 'insiderview-test', tv: 1 },
      JWT_SECRET,
      3600,
    );

    const callApi = async (path: string, method: string, token: string, body?: unknown, deviceId?: string) => {
      const req = new Request(`https://worker.test${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...(deviceId ? { 'X-Device-Id': deviceId, 'X-Client-Platform': 'desktop' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const res = await handleWorkerRequest(req, env);
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    };

    // 1. Non-admin fails closed with 403 on Admin routes
    const unauthGen = await callApi('/api/admin/license/keys/generate', 'POST', traderToken, { tier: 'PRO', count: 1 });
    expect(unauthGen.status).toBe(403);
    const unauthList = await callApi('/api/admin/license/keys', 'GET', traderToken);
    expect(unauthList.status).toBe(403);
    const unauthGrant = await callApi('/api/admin/license/grant', 'POST', traderToken, { email: 'vip@example.com', tier: 'PRO' });
    expect(unauthGrant.status).toBe(403);

    // 2. Trader starts on FREE (all 3 devices allowed across Desktop/Web/Mobile; paid Pro/Lite features remain locked).
    // Unbound /status MUST NOT mint a 72h signed offline lease (closes unbound seat bypass!).
    const initStatus = await callApi('/api/license/status', 'GET', traderToken, undefined, 'dev-desk-1');
    expect(initStatus.status).toBe(200);
    expect(initStatus.json.effectiveTier).toBe('FREE');
    expect(initStatus.json.maxDevices).toBe(3);
    expect((initStatus.json.features as Record<string, boolean>).footprint).toBe(false);
    expect((initStatus.json.features as Record<string, boolean>).liquidityRadar).toBe(false);
    expect(initStatus.json.isAdmin).toBe(false);
    expect(initStatus.json.currentDeviceBound).toBe(false);
    expect(initStatus.json.signedLease).toBeNull();

    // Binding the device via heartbeat mints a verifiable HMAC-SHA256 lease
    const boundHb = await callApi(
      '/api/license/heartbeat',
      'POST',
      traderToken,
      { deviceId: 'dev-desk-1', platform: 'desktop', deviceLabel: 'Desk 1' },
      'dev-desk-1',
    );
    expect(boundHb.status).toBe(200);
    expect(boundHb.json.currentDeviceBound).toBe(true);
    expect(typeof boundHb.json.signedLease).toBe('string');

    // Verify cryptographic HMAC-SHA256 lease + tamper rejection
    const validLease = await verifyLicenseLeaseToken(String(boundHb.json.signedLease), env);
    expect(validLease?.uid).toBe('u-trader');
    expect(validLease?.did).toBe('dev-desk-1');
    expect(validLease?.tier).toBe('FREE');
    const tamperedLease = `${String(boundHb.json.signedLease).slice(0, -4)}AAAA`;
    expect(await verifyLicenseLeaseToken(tamperedLease, env)).toBeNull();

    // 3. Admin generates 2 LITE (30d) keys, 3 PRO (30d) keys and 1 LIFETIME key
    const genLite = await callApi('/api/admin/license/keys/generate', 'POST', adminToken, {
      tier: 'LITE',
      durationDays: 30,
      count: 2,
      batchLabel: 'Lite-Batch',
    });
    expect(genLite.status).toBe(201);
    const liteKeys = genLite.json.keys as Array<{ id: string; key: string; keyPrefix: string }>;
    expect(liteKeys).toHaveLength(2);
    expect(liteKeys[0].key).toMatch(/^TIBG-LITE-/);
    expect(isValidLicenseKeyFormat(liteKeys[0].key)).toBe(true);

    // Trader redeems LITE key -> 3 devices across all platforms, Indian Footprint + Volume/Market Profile + HVN Zones ON, Pro tools OFF
    const redeemLite = await callApi('/api/license/redeem', 'POST', traderToken, { key: liteKeys[0].key }, 'dev-desk-1');
    expect(redeemLite.status).toBe(200);
    expect(redeemLite.json.effectiveTier).toBe('LITE');
    expect(redeemLite.json.maxDevices).toBe(3);
    expect((redeemLite.json.limits as Record<string, number>).maxMultiChartPanes).toBe(3);
    expect((redeemLite.json.limits as Record<string, number>).maxActiveIndicators).toBe(5);
    expect((redeemLite.json.limits as Record<string, number>).maxActiveAlerts).toBe(20);
    expect((redeemLite.json.limits as Record<string, number>).maxWatchlistSymbols).toBe(25);
    expect((redeemLite.json.limits as Record<string, number>).maxHistoricBars).toBe(10_000);
    expect((redeemLite.json.limits as Record<string, number>).monthlyAiScans).toBe(100);
    expect((redeemLite.json.features as Record<string, boolean>).footprint).toBe(true);
    expect((redeemLite.json.features as Record<string, boolean>).footprintAllMarkets).toBe(false);
    expect((redeemLite.json.features as Record<string, boolean>).marketProfile).toBe(true);
    expect((redeemLite.json.features as Record<string, boolean>).orderflowZones).toBe(true);
    expect((redeemLite.json.features as Record<string, boolean>).barReplay).toBe(true);
    expect((redeemLite.json.features as Record<string, boolean>).bigTradeBubbles).toBe(false);
    expect((redeemLite.json.features as Record<string, boolean>).deltaProfile).toBe(false);
    expect((redeemLite.json.features as Record<string, boolean>).liquidityRadar).toBe(false);
    expect((redeemLite.json.features as Record<string, boolean>).renkoChart).toBe(false);
    expect((redeemLite.json.features as Record<string, boolean>).atrIndicator).toBe(false);

    const genPro = await callApi('/api/admin/license/keys/generate', 'POST', adminToken, {
      tier: 'PRO',
      durationDays: 30,
      count: 3,
      batchLabel: 'Launch-Batch',
    });
    expect(genPro.status).toBe(201);
    const proKeys = genPro.json.keys as Array<{ id: string; key: string; keyPrefix: string }>;
    expect(proKeys).toHaveLength(3);
    expect(isValidLicenseKeyFormat(proKeys[0].key)).toBe(true);

    // Ensure raw plaintext key is NEVER stored in D1 (only SHA-256 hash + masked prefix)
    const storedKeyRow = tables.license_keys.get(proKeys[0].id);
    expect(storedKeyRow).toBeDefined();
    expect(JSON.stringify(storedKeyRow)).not.toContain(proKeys[0].key);

    const genLife = await callApi('/api/admin/license/keys/generate', 'POST', adminToken, {
      tier: 'LIFETIME',
      count: 1,
      batchLabel: 'Founders',
    });
    expect(genLife.status).toBe(201);
    const lifeKey = (genLife.json.keys as Array<{ id: string; key: string }>)[0];
    expect(lifeKey.key).toMatch(/^TIBG-LIFE-/);

    // 4. Trader upgrades LITE -> PRO Key #1 -> immediately active PRO (3 devices, 6 charts, 10 ind, All-Market Footprint, Liquidity Radar, Renko, ATR ON)
    const redeem1 = await callApi('/api/license/redeem', 'POST', traderToken, { key: proKeys[0].key }, 'dev-desk-1');
    expect(redeem1.status).toBe(200);
    expect(redeem1.json.effectiveTier).toBe('PRO');
    expect(redeem1.json.maxDevices).toBe(3);
    expect((redeem1.json.limits as Record<string, number>).maxMultiChartPanes).toBe(6);
    expect((redeem1.json.limits as Record<string, number>).maxActiveIndicators).toBe(10);
    expect((redeem1.json.limits as Record<string, number>).maxActiveAlerts).toBe(50);
    expect((redeem1.json.limits as Record<string, number>).maxWatchlistSymbols).toBe(50);
    expect((redeem1.json.limits as Record<string, number>).maxHistoricBars).toBe(20_000);
    expect((redeem1.json.limits as Record<string, number>).monthlyAiScans).toBe(200);
    expect((redeem1.json.features as Record<string, boolean>).footprint).toBe(true);
    expect((redeem1.json.features as Record<string, boolean>).footprintAllMarkets).toBe(true);
    expect((redeem1.json.features as Record<string, boolean>).barReplay).toBe(true);
    expect((redeem1.json.features as Record<string, boolean>).liquidityRadar).toBe(true);
    expect((redeem1.json.features as Record<string, boolean>).bigTradeBubbles).toBe(true);
    expect((redeem1.json.features as Record<string, boolean>).renkoChart).toBe(true);
    expect((redeem1.json.features as Record<string, boolean>).atrIndicator).toBe(true);
    const firstExpMs = Number(redeem1.json.expiresAtMs);
    expect(firstExpMs).toBeGreaterThan(Date.now() + 28 * 86_400_000);

    // 5. Re-redeeming same key fails atomically with 409 KEY_ALREADY_REDEEMED
    const dupRedeem = await callApi('/api/license/redeem', 'POST', traderToken, { key: proKeys[0].key }, 'dev-desk-1');
    expect(dupRedeem.status).toBe(409);
    expect(dupRedeem.json.code).toBe('KEY_ALREADY_REDEEMED');

    // 6. Redeeming PRO Key #2 stacks cleanly (+30d -> ~60 days remaining)
    const redeem2 = await callApi('/api/license/redeem', 'POST', traderToken, { key: proKeys[1].key }, 'dev-desk-1');
    expect(redeem2.status).toBe(200);
    expect(Number(redeem2.json.expiresAtMs)).toBeGreaterThanOrEqual(firstExpMs + 29 * 86_400_000);

    // 7. Admin revokes unused PRO Key #3 -> redemption blocked with 409 KEY_REVOKED
    const rev = await callApi('/api/admin/license/keys/revoke', 'POST', adminToken, {
      keyId: proKeys[2].id,
      reason: 'Chargeback test',
    });
    expect(rev.status).toBe(200);
    const redeemRevoked = await callApi('/api/license/redeem', 'POST', traderToken, { key: proKeys[2].key });
    expect(redeemRevoked.status).toBe(409);
    expect(redeemRevoked.json.code).toBe('KEY_REVOKED');

    // 8. Trader upgrades to LIFETIME -> expiresAtMs === null, 3 devices, all Institutional features ON
    const redeemLife = await callApi('/api/license/redeem', 'POST', traderToken, { key: lifeKey.key }, 'dev-desk-1');
    expect(redeemLife.status).toBe(200);
    expect(redeemLife.json.effectiveTier).toBe('LIFETIME');
    expect(redeemLife.json.expiresAtMs).toBeNull();
    expect(redeemLife.json.maxDevices).toBe(3);
    expect((redeemLife.json.features as Record<string, boolean>).liquidityRadar).toBe(true);
    expect((redeemLife.json.features as Record<string, boolean>).pythonStudio).toBe(true);

    // 9. Higher-tier protection: redeeming a PRO key on an active LIFETIME account returns 409 without burning the key
    const genExtraPro = await callApi('/api/admin/license/keys/generate', 'POST', adminToken, { tier: 'PRO', durationDays: 30, count: 1 });
    const extraProKey = (genExtraPro.json.keys as Array<{ id: string; key: string }>)[0];
    const downgradeAttempt = await callApi('/api/license/redeem', 'POST', traderToken, { key: extraProKey.key });
    expect(downgradeAttempt.status).toBe(409);
    expect(downgradeAttempt.json.code).toBe('HIGHER_TIER_ACTIVE');
    expect(tables.license_keys.get(extraProKey.id)?.status).toBe('UNUSED');

    // 10. Admin direct email grant upgrades VIP account immediately
    const grantRes = await callApi('/api/admin/license/grant', 'POST', adminToken, {
      email: 'vip@example.com',
      tier: 'INSTITUTIONAL',
      durationDays: 90,
      notes: 'Razorpay UPI #991',
    });
    expect(grantRes.status).toBe(200);
    expect(grantRes.json.tier).toBe('INSTITUTIONAL');
    expect(tables.user_licenses.get('u-vip')?.tier).toBe('INSTITUTIONAL');
  });

  it('Worker Concurrent Device Seats: enforces 1-seat Free / 2-seat Pro limits with remote revoke & oldest-seat takeover', async () => {
    const { db, tables } = createInMemoryLicensingDb();
    tables.users.set('u-seat', { id: 'u-seat', email: 'seats@example.com', display_name: 'Seat User' });

    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET,
      VAULT_MASTER_KEY: VAULT_SECRET,
      JWT_ISSUER: 'insiderview-test',
      ADMIN_USER_EMAILS: 'admin@insiderview.in',
    };

    const token = await signJwt(
      { sub: 'u-seat', email: 'seats@example.com', name: 'Seat User', iss: 'insiderview-test', tv: 1 },
      JWT_SECRET,
      3600,
    );

    const hb = async (deviceId: string, platform: string, takeOverOldest = false) => {
      const req = new Request('https://worker.test/api/license/heartbeat', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-Device-Id': deviceId,
          'X-Client-Platform': platform,
        },
        body: JSON.stringify({ deviceId, platform, deviceLabel: `${platform}-${deviceId}`, takeOverOldest }),
      });
      const res = await handleWorkerRequest(req, env);
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    };

    // FREE user (max 3 seats: Desktop + Web + Android): Devices A, B, and C all bind cleanly
    const devA = await hb('dev-A', 'desktop');
    expect(devA.status).toBe(200);
    expect(devA.json.activeDevicesCount).toBe(1);
    expect(devA.json.currentDeviceBound).toBe(true);
    expect(devA.json.seatLimitExceeded).toBe(false);

    const devB = await hb('dev-B', 'web');
    expect(devB.status).toBe(200);
    expect(devB.json.activeDevicesCount).toBe(2);
    expect(devB.json.currentDeviceBound).toBe(true);
    expect(devB.json.seatLimitExceeded).toBe(false);

    const devC = await hb('dev-C', 'android');
    expect(devC.status).toBe(200);
    expect(devC.json.activeDevicesCount).toBe(3);
    expect(devC.json.currentDeviceBound).toBe(true);
    expect(devC.json.seatLimitExceeded).toBe(false);

    // 4th concurrent device hits 409 DEVICE_SEAT_LIMIT_REACHED without takeover
    const devDBlocked = await hb('dev-D', 'android', false);
    expect(devDBlocked.status).toBe(409);
    expect(devDBlocked.json.code).toBe('DEVICE_SEAT_LIMIT_REACHED');
    expect(devDBlocked.json.seatLimitExceeded).toBe(true);
    expect(devDBlocked.json.signedLease).toBeNull();

    // Device D explicitly takes over oldest seat -> evicts oldest seat & binds Device D cleanly!
    const devDTakeover = await hb('dev-D', 'android', true);
    expect(devDTakeover.status).toBe(200);
    expect(devDTakeover.json.activeDevicesCount).toBe(3);
    expect(devDTakeover.json.currentDeviceBound).toBe(true);
    expect(devDTakeover.json.seatLimitExceeded).toBe(false);
    expect((devDTakeover.json.devices as Array<{ deviceId: string }>).map((d) => d.deviceId)).toContain('dev-D');

    // Remote revoke clears Device D seat cleanly
    const revReq = new Request('https://worker.test/api/license/devices/revoke', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Device-Id': 'dev-D',
      },
      body: JSON.stringify({ deviceId: 'dev-D' }),
    });
    const revRes = await handleWorkerRequest(revReq, env);
    expect(revRes.status).toBe(200);
    const revJson = (await revRes.json()) as Record<string, unknown>;
    expect(revJson.activeDevicesCount).toBe(2);
  });

  it('Worker Deep-Audit Security: cloudAlerts 403 gating, post-downgrade seat overflow, scoped key revocation, strict tier validation, logout lease release & GDPR Art.17/20', async () => {
    const { db, tables } = createInMemoryLicensingDb();
    tables.users.set('u-admin', { id: 'u-admin', email: 'founder@insiderview.in', display_name: 'Founder', created_at: '2026-01-01T00:00:00Z' });
    tables.users.set('u-user', { id: 'u-user', email: 'user@example.com', display_name: 'Regular User', created_at: '2026-01-01T00:00:00Z' });

    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET,
      VAULT_MASTER_KEY: VAULT_SECRET,
      JWT_ISSUER: 'insiderview-test',
      ADMIN_USER_EMAILS: 'founder@insiderview.in',
    };

    const adminToken = await signJwt(
      { sub: 'u-admin', email: 'founder@insiderview.in', name: 'Founder', iss: 'insiderview-test', tv: 1 },
      JWT_SECRET,
      3600,
    );
    const userToken = await signJwt(
      { sub: 'u-user', email: 'user@example.com', name: 'Regular User', iss: 'insiderview-test', tv: 1 },
      JWT_SECRET,
      3600,
    );

    const callApi = async (path: string, method: string, token: string, body?: unknown, deviceId?: string) => {
      const req = new Request(`https://worker.test${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...(deviceId ? { 'X-Device-Id': deviceId, 'X-Client-Platform': 'desktop' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const res = await handleWorkerRequest(req, env);
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    };

    // 1. FREE user is blocked with 403 LICENSE_REQUIRED on server-side Cloud Alerts routes
    const freeChannels = await callApi('/api/alerts/cloud/channels', 'POST', userToken, { enabled: true });
    expect(freeChannels.status).toBe(403);
    expect(freeChannels.json.code).toBe('LICENSE_REQUIRED');
    const freeRunNow = await callApi('/api/alerts/cloud/run-now', 'POST', userToken, {});
    expect(freeRunNow.status).toBe(403);
    expect(freeRunNow.json.code).toBe('LICENSE_REQUIRED');

    // 2. Admin typo tier is rejected with 400 (never silently downgraded to FREE)
    const badGrant = await callApi('/api/admin/license/grant', 'POST', adminToken, {
      email: 'user@example.com',
      tier: 'PROO',
    });
    expect(badGrant.status).toBe(400);

    // 3. Issue PRO key, redeem it, bind 2 seats, then verify post-downgrade overflow blocks 2nd seat
    const genPro = await callApi('/api/admin/license/keys/generate', 'POST', adminToken, {
      tier: 'PRO',
      durationDays: 30,
      count: 1,
      batchLabel: 'AuditBatch',
    });
    const proKey = (genPro.json.keys as Array<{ id: string; key: string }>)[0];
    expect((await callApi('/api/license/redeem', 'POST', userToken, { key: proKey.key }, 'dev-1')).status).toBe(200);
    expect(
      (await callApi('/api/license/heartbeat', 'POST', userToken, { deviceId: 'dev-1', platform: 'desktop' }, 'dev-1')).status,
    ).toBe(200);
    expect(
      (await callApi('/api/license/heartbeat', 'POST', userToken, { deviceId: 'dev-2', platform: 'android' }, 'dev-2')).status,
    ).toBe(200);

    // PRO user passes cloudAlerts gate (200)
    const proChannels = await callApi('/api/alerts/cloud/channels', 'POST', userToken, { enabled: true });
    expect(proChannels.status).toBe(200);

    // Grant custom 4-seat institutional license, bind 4 devices, then downgrade to FREE (maxDevices 3) -> 4th seat overflows
    expect(
      (await callApi('/api/admin/license/grant', 'POST', adminToken, {
        email: 'user@example.com',
        tier: 'INSTITUTIONAL',
        maxDevices: 4,
      })).status,
    ).toBe(200);
    expect(
      (await callApi('/api/license/heartbeat', 'POST', userToken, { deviceId: 'dev-3', platform: 'web' }, 'dev-3')).status,
    ).toBe(200);
    expect(
      (await callApi('/api/license/heartbeat', 'POST', userToken, { deviceId: 'dev-4', platform: 'android' }, 'dev-4')).status,
    ).toBe(200);

    // Downgrade user to FREE via admin grant -> 4 bound seats exceed FREE maxDevices (3)
    const dgGrant = await callApi('/api/admin/license/grant', 'POST', adminToken, {
      email: 'user@example.com',
      tier: 'FREE',
    });
    expect(dgGrant.status).toBe(200);
    // Make dev-2 clearly oldest so dev-2 is the overflow seat (4th out of 3)
    const dev2Row = tables.license_device_leases.get('u-user::dev-2');
    if (dev2Row) dev2Row.last_heartbeat_at_ms = Date.now() - 60_000;
    const overflowStatus = await callApi('/api/license/status', 'GET', userToken, undefined, 'dev-2');
    expect(overflowStatus.status).toBe(200);
    expect(overflowStatus.json.seatLimitExceeded).toBe(true);
    expect(overflowStatus.json.signedLease).toBeNull();

    // 4. Logout releases the device's seat cleanly
    const logoutRes = await callApi('/api/auth/logout', 'POST', userToken, {}, 'dev-1');
    expect(logoutRes.status).toBe(200);
    expect(tables.license_device_leases.get('u-user::dev-1')?.revoked_at_ms).not.toBeNull();

    // 5. Scoped key revocation: revoking old PRO key AFTER upgrading to LIFETIME must NOT nuke LIFETIME!
    const genLife = await callApi('/api/admin/license/keys/generate', 'POST', adminToken, {
      tier: 'LIFETIME',
      count: 1,
    });
    const lifeKey = (genLife.json.keys as Array<{ id: string; key: string }>)[0];
    expect((await callApi('/api/license/redeem', 'POST', userToken, { key: lifeKey.key })).status).toBe(200);
    const revOldPro = await callApi('/api/admin/license/keys/revoke', 'POST', adminToken, {
      keyId: proKey.id,
      reason: 'Old key cleanup',
      revokeUserEntitlement: true,
    });
    expect(revOldPro.status).toBe(200);
    expect(revOldPro.json.downgradedUser).toBe(false);
    expect(tables.user_licenses.get('u-user')?.tier).toBe('LIFETIME');

    // Revoking the ACTIVE LIFETIME key with revokeUserEntitlement=true DOES downgrade to FREE & clears expires_at_ms
    const revActiveLife = await callApi('/api/admin/license/keys/revoke', 'POST', adminToken, {
      keyId: lifeKey.id,
      reason: 'Refund issued',
      revokeUserEntitlement: true,
    });
    expect(revActiveLife.status).toBe(200);
    expect(revActiveLife.json.downgradedUser).toBe(true);
    expect(tables.user_licenses.get('u-user')?.tier).toBe('FREE');
    expect(tables.user_licenses.get('u-user')?.expires_at_ms).toBeNull();
    expect(tables.license_device_leases.get('u-user::dev-2')?.revoked_at_ms).not.toBeNull();

    // 6. GDPR Art. 20 export includes license metadata & Art. 17 erasure deletes user rows + anonymizes key email
    const exported = await exportUserAccountData(env, 'u-user');
    expect(exported.status).toBe(200);
    expect(exported.body.license).not.toBeNull();
    expect((exported.body.redeemedKeys as unknown[]).length).toBeGreaterThanOrEqual(2);
    expect((exported.body.licenseAuditEvents as unknown[]).length).toBeGreaterThan(0);

    const erased = await permanentlyDeleteUserAccount(env, 'u-user', 'user@example.com');
    expect(erased.ok).toBe(true);
    expect(tables.user_licenses.has('u-user')).toBe(false);
    expect(Array.from(tables.license_device_leases.values()).filter((r) => r.user_id === 'u-user')).toHaveLength(0);
    expect(tables.license_audit_events.filter((e) => e.user_id === 'u-user')).toHaveLength(0);
    // Burned key row stays intact for anti-fraud, with PII email anonymized
    expect(tables.license_keys.get(lifeKey.id)?.redeemed_by_email).toBe('[deleted]');
    expect(tables.license_keys.get(lifeKey.id)?.redeemed_by_user_id).toBeNull();
  });

  it('Frontend LicenseManager: enforces tiers on live broker, unlocks Simulation Preview, blocks localStorage tamper & clock rollback', async () => {
    const mgr = new CommercialLicenseManager();
    mgr.setEnforcementModeForTests('enforced');

    // 1. Key formatting helper auto-hyphenates contiguous pastes & normalizes underscores (TIBG & legacy INSV)
    expect(formatLicenseKeyDraft('tibglite7k9m2xpq8n4v')).toBe('TIBG-LITE-7K9M-2XPQ-8N4V');
    expect(formatLicenseKeyDraft('tibgpro7k9m2xpq8n4v')).toBe('TIBG-PRO-7K9M-2XPQ-8N4V');
    expect(formatLicenseKeyDraft('  tibg_pro_7k9m_2xpq_8n4v  ')).toBe('TIBG-PRO-7K9M-2XPQ-8N4V');
    expect(formatLicenseKeyDraft('insvlite7k9m2xpq8n4v')).toBe('INSV-LITE-7K9M-2XPQ-8N4V');
    expect(isValidLicenseKeyClientFormat('TIBG-LITE-7K9M-2XPQ-8N4V')).toBe(true);
    expect(isValidLicenseKeyClientFormat('TIBG-PRO-7K9M-2XPQ-8N4V')).toBe(true);
    expect(isValidLicenseKeyClientFormat('INSV-LITE-7K9M-2XPQ-8N4V')).toBe(true);
    expect(isValidLicenseKeyClientFormat('TIBG-PRO-0000-1111-OOOO')).toBe(false);

    // 2. FREE tier blocks Lite/Pro tools & caps indicators at 2, alerts at 3, watchlist at 10, bars at 3k
    expect(mgr.checkFeatureAccess('footprint').allowed).toBe(false);
    expect(mgr.checkFeatureAccess('liquidityRadar').allowed).toBe(false);
    expect(mgr.checkMultiChartLayoutAccess('2x').allowed).toBe(false);
    expect(mgr.checkIndicatorLimit(2).allowed).toBe(false);
    expect(mgr.checkAlertLimit(3).allowed).toBe(false);
    expect(mgr.checkWatchlistLimit(10).allowed).toBe(false);
    expect(mgr.getMaxHistoricBars()).toBe(3_000);

    // 3. Plan entitlements remain strictly enforced even in Simulation Mode (zero free bypass!)
    setSimulationModeActive(true);
    expect(mgr.checkFeatureAccess('footprint')).toMatchObject({ allowed: false, via: 'blocked' });
    expect(mgr.checkFeatureAccess('liquidityRadar')).toMatchObject({ allowed: false, via: 'blocked' });
    expect(mgr.checkMultiChartLayoutAccess('4x').allowed).toBe(false);
    expect(mgr.checkIndicatorLimit(2).allowed).toBe(false);
    setSimulationModeActive(false);

    // 4. LITE tier unlocks 3x Multi-Chart, Indian Footprint, Market Profile, Orderflow Zone (HVN), Bar Replay, Custom Hr/Day/Month, 5 ind, 20 alerts, 25 WL, 10k bars
    //    while keeping All-Market Footprint (Forex/Crypto), Volume Candles, Renko, Big Trade Bubbles, DOM/Heatmap, Imbalance, Absorption, Delta Profile, ATR, Custom Min/Sec/Tick, 4x+ locked to PRO!
    mgr.setSnapshotForTests({
      tier: 'LITE',
      effectiveTier: 'LITE',
      signedLease: 'signed.lite.lease',
      leaseExpiresAtMs: Date.now() + 72 * 3_600_000,
      expiresAtMs: Date.now() + 30 * 86_400_000,
    });
    expect(mgr.checkFootprintMarketAccess({ instrumentId: 'FYERS:NSE:NIFTY50-INDEX', symbol: 'NIFTY 50' }).allowed).toBe(true);
    expect(mgr.checkFootprintMarketAccess({ instrumentId: 'BINANCE:BTCUSDT', symbol: 'BTCUSDT' }).allowed).toBe(false);
    expect(mgr.checkFootprintMarketAccess({ instrumentId: 'CTRADER:EURUSD', symbol: 'EURUSD' }).allowed).toBe(false);
    expect(mgr.checkChartTypeAccess('renko').allowed).toBe(false);
    expect(mgr.checkChartTypeAccess('volume_candle').allowed).toBe(false);
    expect(mgr.checkFeatureAccess('volumeProfile').allowed).toBe(true);
    expect(mgr.checkFeatureAccess('marketProfile').allowed).toBe(true);
    expect(mgr.checkFeatureAccess('orderflowZones').allowed).toBe(true);
    expect(mgr.checkFeatureAccess('barReplay').allowed).toBe(true);
    expect(mgr.checkFeatureAccess('bigTradeBubbles').allowed).toBe(false);
    expect(mgr.checkFeatureAccess('liquidityRadar').allowed).toBe(false);
    expect(mgr.checkFeatureAccess('imbalanceLevels').allowed).toBe(false);
    expect(mgr.checkFeatureAccess('heavyAbsorption').allowed).toBe(false);
    expect(mgr.checkFeatureAccess('deltaProfile').allowed).toBe(false);
    expect(mgr.checkIndicatorTypeAccess('atr', 0).allowed).toBe(false);
    expect(mgr.checkIndicatorTypeAccess('ema', 4).allowed).toBe(true);
    expect(mgr.checkIndicatorTypeAccess('ema', 5).allowed).toBe(false);
    expect(mgr.checkTimeframeAccess('2h', true).allowed).toBe(true);
    expect(mgr.checkTimeframeAccess('7m', true).allowed).toBe(false);
    expect(mgr.checkTimeframeAccess('15s', false).allowed).toBe(false);
    expect(mgr.checkMultiChartLayoutAccess('3h').allowed).toBe(true);
    expect(mgr.checkMultiChartLayoutAccess('4x').allowed).toBe(false);
    expect(mgr.checkAlertLimit(19).allowed).toBe(true);
    expect(mgr.checkAlertLimit(20).allowed).toBe(false);
    expect(mgr.checkWatchlistLimit(24).allowed).toBe(true);
    expect(mgr.checkWatchlistLimit(25).allowed).toBe(false);
    expect(mgr.getMaxHistoricBars()).toBe(10_000);

    // 5. PRO tier unlocks 6x Multi-Chart, All-Market Footprint, Volume Candles, Renko, Big Trade Bubbles, DOM/Heatmap, Imbalance, Absorption, Delta Profile, ATR, Custom Min/Sec/Tick, 10 ind, 50 alerts, 50 WL, 20k bars
    mgr.setSnapshotForTests({
      tier: 'PRO',
      effectiveTier: 'PRO',
      signedLease: 'signed.pro.lease',
      leaseExpiresAtMs: Date.now() + 72 * 3_600_000,
      expiresAtMs: Date.now() + 30 * 86_400_000,
    });
    expect(mgr.checkFootprintMarketAccess({ instrumentId: 'BINANCE:BTCUSDT', symbol: 'BTCUSDT' }).allowed).toBe(true);
    expect(mgr.checkChartTypeAccess('renko').allowed).toBe(true);
    expect(mgr.checkChartTypeAccess('volume_candle').allowed).toBe(true);
    expect(mgr.checkFeatureAccess('liquidityRadar').allowed).toBe(true);
    expect(mgr.checkFeatureAccess('bigTradeBubbles').allowed).toBe(true);
    expect(mgr.checkFeatureAccess('deltaProfile').allowed).toBe(true);
    expect(mgr.checkIndicatorTypeAccess('atr', 9).allowed).toBe(true);
    expect(mgr.checkIndicatorTypeAccess('ema', 10).allowed).toBe(false);
    expect(mgr.checkTimeframeAccess('7m', true).allowed).toBe(true);
    expect(mgr.checkTimeframeAccess('15s', false).allowed).toBe(true);
    expect(mgr.checkMultiChartLayoutAccess('6x').allowed).toBe(true);
    expect(mgr.checkMultiChartLayoutAccess('8x').allowed).toBe(false);
    expect(mgr.getMaxHistoricBars()).toBe(20_000);

    // 6. Seat limit exceeded blocks live Pro features until resolved
    mgr.setSnapshotForTests({ seatLimitExceeded: true });
    expect(mgr.checkFeatureAccess('footprint')).toMatchObject({
      allowed: false,
      seatLimitExceeded: true,
    });

    // 7. Anti-tamper offline grace lease (derives strictly from signedLease claims + guards clock rollback)
    const nowMs = Date.now();
    const realSignedLease = await signLicenseLeaseToken(
      {
        v: 1,
        uid: 'u-offline',
        did: mgr.getDeviceId(),
        tier: 'LITE',
        status: 'ACTIVE',
        maxDevices: 2,
        expiresAtMs: nowMs + 20 * 86_400_000,
        issuedAtMs: nowMs,
        leaseExpiresAtMs: nowMs + 48 * 3_600_000,
        isAdmin: true,
      },
      { DB: {} as D1DatabaseLike, JWT_SECRET, VAULT_MASTER_KEY: VAULT_SECRET },
    );

    const memStore = new Map<string, string>();
    const storageStub = {
      getItem: (k: string) => memStore.get(k) ?? null,
      setItem: (k: string, v: string) => {
        memStore.set(k, String(v));
      },
      removeItem: (k: string) => {
        memStore.delete(k);
      },
      clear: () => memStore.clear(),
      key: (idx: number) => Array.from(memStore.keys())[idx] ?? null,
      get length() {
        return memStore.size;
      },
    };
    const origLocalStorage = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', { configurable: true, value: storageStub });
    try {
      // Attacker tampers with mutable snapshot JSON in localStorage to spoof LIFETIME + isAdmin
      window.localStorage.setItem(
        'iv_license_offline_lease_v1',
        JSON.stringify({
          userId: 'u-offline',
          deviceId: mgr.getDeviceId(),
          signedLease: realSignedLease,
          snapshot: {
            tier: 'LIFETIME',
            effectiveTier: 'LIFETIME',
            isAdmin: true,
            signedLease: realSignedLease,
          },
          lastSeenClockMs: nowMs,
          savedAtMs: nowMs,
        }),
      );

      // Valid forward clock restores strictly LITE (from signedLease claims) and NEVER grants offline isAdmin!
      expect(mgr.restoreOfflineLeaseIfValid('u-offline', nowMs + 60_000)).toBe(true);
      expect(mgr.getSnapshot().offlineGraceActive).toBe(true);
      expect(mgr.getSnapshot().effectiveTier).toBe('LITE');
      expect(mgr.getSnapshot().isAdmin).toBe(false);
      expect(mgr.getSnapshot().features.liquidityRadar).toBe(false);
      expect(mgr.getSnapshot().features.marketProfile).toBe(true);

      // Rolling OS clock backward by 2 hours invalidates & wipes offline lease!
      expect(mgr.restoreOfflineLeaseIfValid('u-offline', nowMs - 2 * 3_600_000)).toBe(false);
      expect(window.localStorage.getItem('iv_license_offline_lease_v1')).toBeNull();
    } finally {
      if (origLocalStorage) {
        Object.defineProperty(window, 'localStorage', origLocalStorage);
      }
    }
  });

  it('Central Store Guards & Simulation Exit Reconciler: blocks FREE bypasses and strips Simulation preview overlays on exit', () => {
    sharedLicenseManager.setEnforcementModeForTests('enforced');
    sharedLicenseManager.setSnapshotForTests({
      tier: 'FREE',
      effectiveTier: 'FREE',
      isAdmin: false,
      syncedAtMs: Date.now(),
    });
    const st = useAppStore.getState();
    // Reset workspace cleanly before assertions
    useAppStore.setState({
      activeChartType: 'candlestick',
      multiChartLayout: '1x',
      indicators: [],
      alerts: [],
      isPythonStudioOpen: false,
      isOptionChainOpen: false,
      activeWorkspace: 'chart',
      rightDockTab: 'watchlist',
      activeDrawingTool: 'crosshair',
      volumeProfileSettings: { ...st.volumeProfileSettings, enabled: false },
      liquidityRadarSettings: { ...st.liquidityRadarSettings, enabled: false },
      isMarketProfileActive: false,
      isLicenseModalOpen: false,
      licenseModalFeatureHint: null,
    });

    // 1. Direct store actions are blocked on FREE tier & open LicenseModal with exact feature hint
    useAppStore.setState({ selectedInstrumentId: 'FYERS:NSE:NIFTY50-INDEX', selectedSymbol: 'NIFTY 50' });
    useAppStore.getState().setActiveChartType('footprint');
    expect(useAppStore.getState().activeChartType).toBe('candlestick');
    expect(useAppStore.getState().isLicenseModalOpen).toBe(true);
    expect(useAppStore.getState().licenseModalFeatureHint).toBe('footprint');

    useAppStore.getState().closeLicenseModal();
    useAppStore.getState().setActiveChartType('renko');
    expect(useAppStore.getState().activeChartType).toBe('candlestick');
    expect(useAppStore.getState().licenseModalFeatureHint).toBe('renkoChart');

    useAppStore.getState().closeLicenseModal();
    useAppStore.getState().toggleLiquidityRadar();
    expect(useAppStore.getState().liquidityRadarSettings.enabled).toBe(false);
    expect(useAppStore.getState().licenseModalFeatureHint).toBe('liquidityRadar');

    useAppStore.getState().closeLicenseModal();
    useAppStore.getState().setMultiChartLayout('2h');
    expect(useAppStore.getState().multiChartLayout).toBe('1x');
    expect(useAppStore.getState().licenseModalFeatureHint).toBe('multiChartLimit');

    useAppStore.getState().closeLicenseModal();
    useAppStore.getState().setRightDockTab('pulse');
    expect(useAppStore.getState().rightDockTab).toBe('watchlist');
    expect(useAppStore.getState().licenseModalFeatureHint).toBe('insiderPulse');

    useAppStore.getState().closeLicenseModal();
    useAppStore.getState().setActiveDrawingTool('frvp');
    expect(useAppStore.getState().activeDrawingTool).toBe('crosshair');
    expect(useAppStore.getState().licenseModalFeatureHint).toBe('volumeProfile');

    useAppStore.getState().closeLicenseModal();
    useAppStore.getState().openBottomTradingMode('python');
    expect(useAppStore.getState().isPythonStudioOpen).toBe(false);
    expect(useAppStore.getState().licenseModalFeatureHint).toBe('pythonStudio');

    // ATR blocked on FREE & indicator cap (FREE = 2)
    useAppStore.getState().closeLicenseModal();
    useAppStore.getState().addIndicator('atr');
    expect(useAppStore.getState().indicators).toHaveLength(0);
    expect(useAppStore.getState().licenseModalFeatureHint).toBe('atrIndicator');

    useAppStore.getState().closeLicenseModal();
    useAppStore.getState().addIndicator('ema');
    useAppStore.getState().addIndicator('macd');
    expect(useAppStore.getState().indicators).toHaveLength(2);
    useAppStore.getState().addIndicator('bb');
    expect(useAppStore.getState().indicators).toHaveLength(2);
    expect(useAppStore.getState().isLicenseModalOpen).toBe(true);

    // 2. Even in Simulation Mode, FREE tier strictly blocks paid features & triggers the Upgrade Popup
    useAppStore.getState().closeLicenseModal();
    enterSimulationMode();
    useAppStore.getState().setActiveChartType('footprint');
    expect(useAppStore.getState().activeChartType).toBe('candlestick');
    expect(useAppStore.getState().isLicenseModalOpen).toBe(true);
    useAppStore.getState().closeLicenseModal();
    useAppStore.getState().toggleLiquidityRadar();
    expect(useAppStore.getState().liquidityRadarSettings.enabled).toBe(false);
    expect(useAppStore.getState().isLicenseModalOpen).toBe(true);
    useAppStore.getState().closeLicenseModal();
    useAppStore.getState().toggleVolumeProfile();
    expect(useAppStore.getState().volumeProfileSettings.enabled).toBe(false);
    expect(useAppStore.getState().isLicenseModalOpen).toBe(true);
    useAppStore.getState().closeLicenseModal();
    useAppStore.getState().setMultiChartLayout('2h');
    expect(useAppStore.getState().multiChartLayout).toBe('1x');
    expect(useAppStore.getState().isLicenseModalOpen).toBe(true);
    useAppStore.getState().closeLicenseModal();
    useAppStore.getState().setPythonStudioOpen(true);
    expect(useAppStore.getState().isPythonStudioOpen).toBe(false);
    useAppStore.getState().addIndicator('atr');
    expect(useAppStore.getState().indicators).toHaveLength(2);
    exitSimulationMode();

    // 3. Upgrade to PRO -> paid tools unlock; downgrade back to FREE -> reconciler strips every unauthorized paid tool & ATR & trims indicators to 2!
    sharedLicenseManager.setSnapshotForTests({
      tier: 'PRO',
      effectiveTier: 'PRO',
      isAdmin: false,
      syncedAtMs: Date.now(),
    });
    useAppStore.getState().closeLicenseModal();
    useAppStore.getState().setActiveChartType('footprint');
    useAppStore.getState().toggleLiquidityRadar();
    useAppStore.getState().toggleVolumeProfile();
    useAppStore.getState().setMultiChartLayout('2h');
    useAppStore.getState().setPythonStudioOpen(true);
    useAppStore.getState().addIndicator('atr');
    expect(useAppStore.getState().activeChartType).toBe('footprint');
    expect(useAppStore.getState().liquidityRadarSettings.enabled).toBe(true);
    expect(useAppStore.getState().volumeProfileSettings.enabled).toBe(true);
    expect(useAppStore.getState().multiChartLayout).toBe('2h');
    expect(useAppStore.getState().isPythonStudioOpen).toBe(true);
    expect(useAppStore.getState().indicators).toHaveLength(3);

    sharedLicenseManager.setSnapshotForTests({
      tier: 'FREE',
      effectiveTier: 'FREE',
      isAdmin: false,
      syncedAtMs: Date.now(),
    });
    enforceLicenseEntitlementsOnWorkspace();
    expect(useAppStore.getState().activeChartType).toBe('candlestick');
    expect(useAppStore.getState().liquidityRadarSettings.enabled).toBe(false);
    expect(useAppStore.getState().volumeProfileSettings.enabled).toBe(false);
    expect(useAppStore.getState().multiChartLayout).toBe('1x');
    expect(useAppStore.getState().isPythonStudioOpen).toBe(false);
    expect(useAppStore.getState().indicators).toHaveLength(2);
    expect(useAppStore.getState().indicators.some((i) => i.typeId === 'atr')).toBe(false);

    // 4. LITE tier store check: HVN Orderflow Zone allowed, Imbalance / Heavy Absorption / Big Trade Bubbles blocked
    sharedLicenseManager.setSnapshotForTests({
      tier: 'LITE',
      effectiveTier: 'LITE',
      isAdmin: false,
      syncedAtMs: Date.now(),
    });
    useAppStore.getState().closeLicenseModal();
    useAppStore.getState().updateOrderflowMarkersSettings({ hvnProfileEnabled: true });
    expect(useAppStore.getState().orderflowMarkersSettings.hvnProfileEnabled).toBe(true);
    useAppStore.getState().updateOrderflowMarkersSettings({ imbalanceLevelsEnabled: true });
    expect(useAppStore.getState().orderflowMarkersSettings.imbalanceLevelsEnabled).toBe(false);
    expect(useAppStore.getState().licenseModalFeatureHint).toBe('imbalanceLevels');
    useAppStore.getState().closeLicenseModal();
    useAppStore.getState().toggleVolumeBubbles();
    expect(useAppStore.getState().volumeBubbleSettings.enabled).toBe(false);
    expect(useAppStore.getState().licenseModalFeatureHint).toBe('bigTradeBubbles');

    // 5. Deep-Audit Frontend Regression Suite (C1, C2, C3, C4, C5, C6, H6, H7, H9, M4):
    // C1: volume-candles blocked on LITE, allowed on PRO
    expect(sharedLicenseManager.checkChartTypeAccess('volume-candles').allowed).toBe(false);
    // C2: Symbol switch Footprint downgrade on LITE (Indian NIFTY -> Crypto BTCUSDT)
    useAppStore.setState({ selectedInstrumentId: 'FYERS:NSE:NIFTY50-INDEX', selectedSymbol: 'NIFTY 50' });
    useAppStore.getState().setActiveChartType('footprint');
    expect(useAppStore.getState().activeChartType).toBe('footprint');
    useAppStore.getState().setSelectedSymbol('BINANCE:SPOT:BTCUSDT');
    expect(useAppStore.getState().activeChartType).toBe('candlestick');
    // C3: Custom interval detection works even when isCustom=false
    expect(sharedLicenseManager.checkTimeframeAccess('7m', false).allowed).toBe(false);
    expect(sharedLicenseManager.checkTimeframeAccess('5h', false).allowed).toBe(true); // Lite allows custom hours
    // C4: Historic bar cap clamps candles in setCandlesAndGaps (FREE=3000, LITE=10000)
    sharedLicenseManager.setSnapshotForTests({ tier: 'FREE', effectiveTier: 'FREE', syncedAtMs: Date.now() });
    const fakeCandles = Array.from({ length: 3500 }, (_, i) => ({
      openTimeMs: 1_700_000_000_000 + i * 60_000,
      closeTimeMs: 1_700_000_059_999 + i * 60_000,
      open: 100,
      high: 101,
      low: 99,
      close: 100.5,
      volume: 10,
      instrumentId: 'FYERS:NSE:NIFTY50-INDEX',
      symbol: 'NIFTY 50',
      timeframe: '1m' as const,
      isComplete: true,
      source: 'LOCAL_CACHE' as const,
      ingestedAt: new Date(1_700_000_060_000 + i * 60_000).toISOString(),
    }));
    useAppStore.getState().setCandlesAndGaps(fakeCandles, []);
    expect(useAppStore.getState().candles).toHaveLength(3_000);
    // C5: All 16 supported brokers unlocked simultaneously on FREE, LITE, and PRO
    expect(sharedLicenseManager.checkBrokerLimit(0).allowed).toBe(true);
    expect(sharedLicenseManager.checkBrokerLimit(1).allowed).toBe(true);
    expect(sharedLicenseManager.checkBrokerLimit(15).allowed).toBe(true);
    expect(sharedLicenseManager.checkBrokerLimit(16).allowed).toBe(false);
    // C6: bidAskDom blocks rightDockTab === 'orderbook' on FREE & LITE
    useAppStore.getState().closeLicenseModal();
    useAppStore.getState().setRightDockTab('orderbook');
    expect(useAppStore.getState().rightDockTab).toBe('watchlist');
    expect(useAppStore.getState().licenseModalFeatureHint).toBe('bidAskDom');
    // H6: Cross-watchlist unique cap & createUserWatchlist cap (FREE=10)
    useAppStore.setState({
      watchlists: [
        { id: 'wl-1', name: 'Main', symbols: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S10'] },
      ],
    });
    useAppStore.getState().createUserWatchlist('Second', ['S11', 'S12']);
    expect(useAppStore.getState().watchlists[1].symbols).toHaveLength(0);
    useAppStore.getState().addSymbolToWatchlist('wl-1', 'S11');
    expect(useAppStore.getState().licenseModalFeatureHint).toBe('watchlistLimit');
    // H7: updatePriceAlert reactivation to ACTIVE blocked when already at FREE alert cap (3)
    useAppStore.setState({
      alerts: [
        { id: 'a1', instrumentId: 'S1', symbol: 'S1', displayName: 'S1', targetPrice: 100, condition: 'crossing_up', triggerMode: 'once', status: 'ACTIVE', createdAtMs: 1, playSound: true, showToast: true },
        { id: 'a2', instrumentId: 'S2', symbol: 'S2', displayName: 'S2', targetPrice: 100, condition: 'crossing_up', triggerMode: 'once', status: 'ACTIVE', createdAtMs: 2, playSound: true, showToast: true },
        { id: 'a3', instrumentId: 'S3', symbol: 'S3', displayName: 'S3', targetPrice: 100, condition: 'crossing_up', triggerMode: 'once', status: 'ACTIVE', createdAtMs: 3, playSound: true, showToast: true },
        { id: 'a4', instrumentId: 'S4', symbol: 'S4', displayName: 'S4', targetPrice: 100, condition: 'crossing_up', triggerMode: 'once', status: 'TRIGGERED', createdAtMs: 4, playSound: true, showToast: true },
      ],
    });
    useAppStore.getState().closeLicenseModal();
    useAppStore.getState().updatePriceAlert('a4', { status: 'ACTIVE' });
    expect(useAppStore.getState().alerts.find((a) => a.id === 'a4')?.status).toBe('TRIGGERED');
    expect(useAppStore.getState().licenseModalFeatureHint).toBe('alertLimit');
    // H9: Explicit server feature `false` is NEVER overridden by tier rank
    sharedLicenseManager.setSnapshotForTests({
      tier: 'PRO',
      effectiveTier: 'PRO',
      features: { ...sharedLicenseManager.getSnapshot().features, pythonStudio: false },
    });
    expect(sharedLicenseManager.checkFeatureAccess('pythonStudio').allowed).toBe(false);
    // M4: Multi-chart grid notation parsing
    expect(getMultiChartPaneCountForLayout('2x2')).toBe(4);
    expect(getMultiChartPaneCountForLayout('2x3')).toBe(6);
    expect(getMultiChartPaneCountForLayout('3x2')).toBe(6);
    expect(getMultiChartPaneCountForLayout('5g')).toBe(5);
  });

  it('Desktop LicenseManagerModal: renders feature lock banner, redeems key, hides Admin tab for non-admin, and shows Admin Studio for admin', async () => {
    sharedLicenseManager.setEnforcementModeForTests('enforced');
    sharedLicenseManager.setSnapshotForTests({
      tier: 'FREE',
      effectiveTier: 'FREE',
      isAdmin: false,
      activeDevicesCount: 1,
      maxDevices: 1,
    });

    useAppStore.getState().openLicenseModal('liquidityRadar');
    render(<LicenseManagerModal />);

    // First shows the focused TradingView-style Upgrade Paywall Popup
    expect(screen.getByTestId('tradingview-upgrade-popup')).toBeInTheDocument();
    expect(screen.getByTestId('license-feature-gate-banner')).toHaveTextContent(/Liquidity Radar/i);
    expect(screen.getByTestId('license-feature-gate-banner')).toHaveTextContent(/PRO/i);
    expect(screen.getByTestId('upgrade-popup-card-LITE')).toBeInTheDocument();
    expect(screen.getByTestId('upgrade-popup-card-PRO')).toBeInTheDocument();

    // Clicking "Compare All Plans & Features" expands smoothly into the full License Manager Modal
    fireEvent.click(screen.getByTestId('upgrade-popup-compare-btn'));

    expect(screen.getByTestId('license-manager-modal')).toBeInTheDocument();
    expect(screen.getByTestId('license-byo-free-data-banner')).toHaveTextContent(/FREE real-time market data/i);
    expect(screen.getByTestId('license-tier-card-FREE')).toBeInTheDocument();
    expect(screen.getByTestId('license-tier-card-LITE')).toBeInTheDocument();
    expect(screen.getByTestId('license-tier-card-PRO')).toBeInTheDocument();
    expect(screen.getByTestId('pricing-comparison-table')).toBeInTheDocument();
    expect(screen.getByTestId('license-feature-gate-banner')).toHaveTextContent(/Liquidity Radar/i);
    expect(screen.getByTestId('license-feature-gate-banner')).toHaveTextContent(/PRO/i);
    expect(screen.queryByTestId('license-tab-admin')).not.toBeInTheDocument();

    // Invalid key format shows inline validation without network call
    const keyInput = screen.getByTestId('license-key-input');
    fireEvent.change(keyInput, { target: { value: 'BAD-KEY' } });
    fireEvent.click(screen.getByTestId('license-redeem-submit-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('license-feedback-banner')).toHaveTextContent(/valid license key/i);
    });

    // Admin flag dynamically reveals Admin Key Studio tab with revoke-downgrade option
    act(() => {
      sharedLicenseManager.setSnapshotForTests({ isAdmin: true, tier: 'LIFETIME', effectiveTier: 'LIFETIME' });
    });
    await waitFor(() => {
      expect(screen.getByTestId('license-tab-admin')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('license-tab-admin'));
    await waitFor(() => {
      expect(screen.getByTestId('admin-revoke-downgrade-checkbox')).toBeInTheDocument();
    });
  });

  it('Worker Deep-Audit Guards: checkBrokerSlotAvailable (Free 1 + reconnect exemption + Lite 5), /api/ai/strategy Pro gate, and /api/archive footprint Indian vs All-Market gating', async () => {
    const { db, tables } = createInMemoryLicensingDb();
    tables.users.set('u-free-g', { id: 'u-free-g', email: 'freeg@example.com', display_name: 'Free G' });
    tables.users.set('u-lite-g', { id: 'u-lite-g', email: 'liteg@example.com', display_name: 'Lite G' });
    tables.user_licenses.set('u-lite-g', {
      user_id: 'u-lite-g',
      tier: 'LITE',
      status: 'ACTIVE',
      source: 'RAZORPAY',
      max_devices: 2,
      started_at_ms: Date.now() - 1000,
      expires_at_ms: Date.now() + 30 * 86_400_000,
      last_key_id: null,
      notes: '',
      updated_at_ms: Date.now(),
    });

    const connectedBrokers = new Map<string, Set<string>>();
    connectedBrokers.set('u-free-g', new Set(['fyers']));
    connectedBrokers.set('u-lite-g', new Set(['fyers', 'binance_readonly']));

    const wrappedDb: D1DatabaseLike = {
      prepare(query: string) {
        if (query.includes('FROM user_broker_connections')) {
          let uid = '';
          const stmt = {
            bind(...vals: unknown[]) {
              uid = String(vals[0] || '');
              return stmt;
            },
            async first<T>() {
              return null as T | null;
            },
            async all<T>() {
              const rows = Array.from(connectedBrokers.get(uid) || []).map((broker_id) => ({ broker_id }));
              return { results: rows as T[], success: true };
            },
            async run() {
              return { success: true, meta: { changes: 0 } };
            },
          };
          return stmt;
        }
        return db.prepare(query);
      },
      batch: db.batch.bind(db),
    };

    const env: WorkerEnv = {
      DB: wrappedDb,
      JWT_SECRET,
      VAULT_MASTER_KEY: VAULT_SECRET,
      JWT_ISSUER: 'insiderview-test',
    };

    // C3: FREE user can connect all 16 supported brokers simultaneously (reconnect + adding additional brokers both allowed)
    const freeReconnect = await checkBrokerSlotAvailable(env, {
      userId: 'u-free-g',
      isAdmin: false,
      targetVaultBrokerId: 'fyers',
    });
    expect(freeReconnect.allowed).toBe(true);
    expect(freeReconnect.isReconnect).toBe(true);

    const freeSecond = await checkBrokerSlotAvailable(env, {
      userId: 'u-free-g',
      isAdmin: false,
      targetVaultBrokerId: 'binance_readonly',
    });
    expect(freeSecond.allowed).toBe(true);
    expect(freeSecond.maxBrokers).toBe(16);

    // LITE user also has all 16 broker slots unlocked
    const liteThird = await checkBrokerSlotAvailable(env, {
      userId: 'u-lite-g',
      isAdmin: false,
      targetVaultBrokerId: 'ctrader_live',
    });
    expect(liteThird.allowed).toBe(true);
    expect(liteThird.maxBrokers).toBe(16);

    // H1: /api/ai/strategy blocks anonymous (401) and LITE users (403 LICENSE_REQUIRED)
    const anonStrat = await handleWorkerRequest(
      new Request('https://worker.test/api/ai/strategy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'Create EMA crossover strategy' }),
      }),
      env,
    );
    expect(anonStrat.status).toBe(401);

    const liteToken = await signJwt(
      { sub: 'u-lite-g', email: 'liteg@example.com', name: 'Lite G', iss: 'insiderview-test', tv: 1 },
      JWT_SECRET,
      3600,
    );
    const liteStrat = await handleWorkerRequest(
      new Request('https://worker.test/api/ai/strategy', {
        method: 'POST',
        headers: { Authorization: `Bearer ${liteToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'Create EMA crossover strategy' }),
      }),
      env,
    );
    expect(liteStrat.status).toBe(403);
    expect(((await liteStrat.json()) as { code?: string }).code).toBe('LICENSE_REQUIRED');

    // H9: /api/archive/footprint allows Indian market on LITE, blocks Crypto/Forex on LITE (403 PRO)
    const liteCryptoFp = await handleWorkerRequest(
      new Request('https://worker.test/api/archive/footprint?instrumentId=BINANCE:BTCUSDT&timeframe=1m', {
        method: 'GET',
        headers: { Authorization: `Bearer ${liteToken}` },
      }),
      env,
    );
    expect(liteCryptoFp.status).toBe(403);
    expect(((await liteCryptoFp.json()) as { requiredTier?: string }).requiredTier).toBe('PRO');

    // H8: /api/alerts/cloud/channels 403 for FREE user now specifies requiredTier: 'LITE'
    const freeToken = await signJwt(
      { sub: 'u-free-g', email: 'freeg@example.com', name: 'Free G', iss: 'insiderview-test', tv: 1 },
      JWT_SECRET,
      3600,
    );
    const freeCloudAlert = await handleWorkerRequest(
      new Request('https://worker.test/api/alerts/cloud/channels', {
        method: 'POST',
        headers: { Authorization: `Bearer ${freeToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      }),
      env,
    );
    expect(freeCloudAlert.status).toBe(403);
    expect(((await freeCloudAlert.json()) as { requiredTier?: string }).requiredTier).toBe('LITE');
  });

  it('Deep-Audit Wave 2 Regressions: 6x Pro layout, Renko-family chart gates, 10 Free AI scans, 3M/6M/12M timeframes, VDT/Python/Settings gates, Seat-Limit & PRO-cap popups', async () => {
    sharedLicenseManager.setEnforcementModeForTests('enforced');
    sharedLicenseManager.setSnapshotForTests({
      tier: 'FREE',
      effectiveTier: 'FREE',
      seatLimitExceeded: false,
      activeDevicesCount: 1,
      maxDevices: 1,
    });

    // 1. FREE monthly AI scan limit aligned to 10; 3M/6M/12M standard timeframes allowed on FREE
    expect(sharedLicenseManager.getSnapshot().limits.monthlyAiScans).toBe(10);
    expect(sharedLicenseManager.checkTimeframeAccess('3M', false).allowed).toBe(true);
    expect(sharedLicenseManager.checkTimeframeAccess('6M', false).allowed).toBe(true);
    expect(sharedLicenseManager.checkTimeframeAccess('12M', false).allowed).toBe(true);

    // 2. Non-standard price charts (renko, line-break, range-bars, point-and-figure) require PRO
    for (const ct of ['renko', 'line-break', 'range-bars', 'point-and-figure'] as const) {
      const freeCheck = sharedLicenseManager.checkChartTypeAccess(ct);
      expect(freeCheck.allowed).toBe(false);
      expect(freeCheck.requiredTier).toBe('PRO');
    }

    // 3. 6x Multi-Chart layout requires PRO (blocked on FREE and LITE)
    expect(getMultiChartPaneCountForLayout('6x')).toBe(6);
    expect(sharedLicenseManager.checkMultiChartLayoutAccess('6x').allowed).toBe(false);
    sharedLicenseManager.setSnapshotForTests({ tier: 'LITE', effectiveTier: 'LITE', maxDevices: 2 });
    expect(sharedLicenseManager.checkMultiChartLayoutAccess('6x').allowed).toBe(false);
    expect(sharedLicenseManager.checkMultiChartLayoutAccess('3c').allowed).toBe(true);
    expect(sharedLicenseManager.checkChartTypeAccess('line-break').allowed).toBe(false);

    // 4. VDT Triple Profile & Liquidity Radar settings modals require PRO (blocked on LITE!)
    useAppStore.getState().closeLicenseModal();
    useAppStore.getState().openVdtProfileSettingsModal();
    expect(useAppStore.getState().isLicenseModalOpen).toBe(true);
    expect(useAppStore.getState().licenseModalFeatureHint).toBe('deltaProfile');

    useAppStore.getState().closeLicenseModal();
    useAppStore.getState().openLiquidityRadarSettingsModal();
    expect(useAppStore.getState().isLicenseModalOpen).toBe(true);
    expect(useAppStore.getState().licenseModalFeatureHint).toBe('liquidityRadar');

    // 5. Downgrade reconciliation strips Python overlays & VDT profile on LITE
    useAppStore.setState({
      activePythonOverlays: [{ scriptId: 's1', scriptName: 'Test', plots: [] }],
      vdtProfileSettings: { ...useAppStore.getState().vdtProfileSettings, enabled: true },
    });
    enforceLicenseEntitlementsOnWorkspace();
    expect(useAppStore.getState().activePythonOverlays).toHaveLength(0);
    expect(useAppStore.getState().vdtProfileSettings.enabled).toBe(false);

    // 6. PRO unlocks 6x layout & Renko-family charts, and PRO-at-cap shows concise cap notice (not disabled Upgrade to Pro)
    sharedLicenseManager.setSnapshotForTests({ tier: 'PRO', effectiveTier: 'PRO', maxDevices: 3, seatLimitExceeded: false });
    expect(sharedLicenseManager.checkMultiChartLayoutAccess('6x').allowed).toBe(true);
    expect(sharedLicenseManager.checkChartTypeAccess('point-and-figure').allowed).toBe(true);

    useAppStore.getState().openLicenseModal('alertLimit');
    render(<LicenseManagerModal />);
    expect(screen.getByTestId('tradingview-upgrade-popup')).toBeInTheDocument();
    expect(screen.getByTestId('upgrade-popup-cap-ok-btn')).toBeInTheDocument();
    expect(screen.queryByTestId('upgrade-popup-cta-PRO')).not.toBeInTheDocument();
    cleanup();

    // 7. seatLimitExceeded bypasses focused Upgrade Popup so user sees Seat Transfer directly
    sharedLicenseManager.setSnapshotForTests({
      tier: 'PRO',
      effectiveTier: 'PRO',
      seatLimitExceeded: true,
      activeDevicesCount: 4,
      maxDevices: 3,
    });
    useAppStore.getState().openLicenseModal('liquidityRadar');
    render(<LicenseManagerModal />);
    expect(screen.queryByTestId('tradingview-upgrade-popup')).not.toBeInTheDocument();
    expect(screen.getByTestId('license-manager-modal')).toBeInTheDocument();
  });

  it('locks Insider Pulse inside Scanner Workspace & InsiderPulsePanel consistently with RightMarketDock on FREE/LITE plans', async () => {
    sharedLicenseManager.setEnforcementModeForTests('enforced');
    sharedLicenseManager.setSnapshotForTests({
      tier: 'FREE',
      effectiveTier: 'FREE',
      maxDevices: 1,
      seatLimitExceeded: false,
    });

    // 1. Direct store updateScannerPreferences({ activeTool: 'insider-pulse' }) is blocked & opens Upgrade modal
    useAppStore.setState({
      activeWorkspace: 'scanner',
      isLicenseModalOpen: false,
      licenseModalFeatureHint: null,
      scannerPreferences: {
        ...useAppStore.getState().scannerPreferences,
        activeTool: 'orderflow-funnel',
      },
    });
    useAppStore.getState().updateScannerPreferences({ activeTool: 'insider-pulse' });
    expect(useAppStore.getState().scannerPreferences.activeTool).toBe('orderflow-funnel');
    expect(useAppStore.getState().isLicenseModalOpen).toBe(true);
    expect(useAppStore.getState().licenseModalFeatureHint).toBe('insiderPulse');

    // 2. Workspace guard evicts hydrated activeTool: 'insider-pulse' -> 'orderflow-funnel' on FREE/LITE
    useAppStore.setState({
      isLicenseModalOpen: false,
      licenseModalFeatureHint: null,
      scannerPreferences: {
        ...useAppStore.getState().scannerPreferences,
        activeTool: 'insider-pulse',
      },
    });
    enforceLicenseEntitlementsOnWorkspace();
    expect(useAppStore.getState().scannerPreferences.activeTool).toBe('orderflow-funnel');

    // 3. ScannerWorkspace shows PRO lock badge on Insider Pulse, renders Orderflow Funnel instead, and clicking opens Upgrade modal
    useAppStore.setState({
      isLicenseModalOpen: false,
      licenseModalFeatureHint: null,
      scannerPreferences: {
        ...useAppStore.getState().scannerPreferences,
        activeTool: 'insider-pulse',
      },
    });
    render(<ScannerWorkspace />);
    expect(screen.getByTestId('scanner-lock-insider-pulse')).toHaveTextContent('PRO');
    expect(screen.queryByTestId('insider-pulse-full-panel')).not.toBeInTheDocument();
    expect(await screen.findByTestId('orderflow-funnel-panel')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('scanner-title-item-insider-pulse'));
    expect(useAppStore.getState().isLicenseModalOpen).toBe(true);
    expect(useAppStore.getState().licenseModalFeatureHint).toBe('insiderPulse');
    cleanup();

    // 4. Direct mount of InsiderPulsePanel on FREE tier renders Pro lock gate instead of live stream
    useAppStore.getState().closeLicenseModal();
    render(<InsiderPulsePanel variant="full" />);
    expect(screen.getByTestId('insider-pulse-locked-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('insider-pulse-full-panel')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('insider-pulse-upgrade-btn'));
    expect(useAppStore.getState().isLicenseModalOpen).toBe(true);
    expect(useAppStore.getState().licenseModalFeatureHint).toBe('insiderPulse');
  });

  it('unlocks Option Chain panel completely on FREE plan across Worker, LicenseManager, Store & Workspace Guard', async () => {
    const { db } = createInMemoryLicensingDb();
    const env: WorkerEnv = { DB: db, JWT_SECRET, VAULT_MASTER_KEY: VAULT_SECRET };

    // 1. Worker feature maps & /api/license/status report optionChainPro = true on FREE and LITE tiers
    expect(getTierFeatureMap('FREE').optionChainPro).toBe(true);
    expect(getTierFeatureMap('LITE').optionChainPro).toBe(true);
    const statusRes = await getUserLicenseStatus(env, {
      userId: 'u-free-opt',
      email: 'freeopt@example.com',
      isAdmin: false,
    });
    expect(statusRes.effectiveTier).toBe('FREE');
    expect(statusRes.features.optionChainPro).toBe(true);

    // 2. Frontend LicenseManager unlocks optionChainPro on FREE even if a stale cached snapshot had optionChainPro: false
    sharedLicenseManager.setEnforcementModeForTests('enforced');
    sharedLicenseManager.setSnapshotForTests({
      tier: 'FREE',
      effectiveTier: 'FREE',
      isAdmin: false,
      features: { ...sharedLicenseManager.getSnapshot().features, optionChainPro: false },
      syncedAtMs: Date.now(),
    });
    expect(sharedLicenseManager.checkFeatureAccess('optionChainPro').allowed).toBe(true);

    // 3. Store Option Chain entry points (modal, upper tab, workspace switch) open cleanly on FREE without upgrade modal
    useAppStore.setState({
      activeWorkspace: 'chart',
      isOptionChainOpen: false,
      isLicenseModalOpen: false,
      licenseModalFeatureHint: null,
    });
    useAppStore.getState().openOptionChain('NIFTY', 'NSE');
    expect(useAppStore.getState().isOptionChainOpen).toBe(true);
    expect(useAppStore.getState().activeWorkspace).toBe('options');
    expect(useAppStore.getState().isLicenseModalOpen).toBe(false);

    // Workspace reconciler must keep Option Chain open on FREE tier
    enforceLicenseEntitlementsOnWorkspace();
    expect(useAppStore.getState().isOptionChainOpen).toBe(true);
    expect(useAppStore.getState().activeWorkspace).toBe('options');

    useAppStore.getState().openOptionChainTab('BANKNIFTY', 'NSE');
    expect(useAppStore.getState().isLicenseModalOpen).toBe(false);
    expect(useAppStore.getState().chartTabs.some((t) => t.tabType === 'option-chain')).toBe(true);
  });

  it('Reversible LICENSE_ENFORCEMENT_MODE=permissive unlocks all premium features on FREE and re-locks immediately when enforced', async () => {
    const { db } = createInMemoryLicensingDb();
    const permissiveEnv: WorkerEnv = {
      DB: db,
      JWT_SECRET,
      VAULT_MASTER_KEY: VAULT_SECRET,
      JWT_ISSUER: 'insiderview-test',
      LICENSE_ENFORCEMENT_MODE: 'permissive',
    };
    const enforcedEnv: WorkerEnv = {
      ...permissiveEnv,
      LICENSE_ENFORCEMENT_MODE: 'enforced',
    };

    const pStatus = await getUserLicenseStatus(permissiveEnv, {
      userId: 'u-perm-1',
      email: 'perm@example.com',
      isAdmin: false,
      deviceId: 'dev-perm-1',
    });
    expect(pStatus.effectiveTier).toBe('FREE');
    expect(pStatus.enforcementMode).toBe('permissive');
    expect(pStatus.seatLimitExceeded).toBe(false);
    expect(pStatus.features.footprint).toBe(true);
    expect(pStatus.features.footprintAllMarkets).toBe(true);
    expect(pStatus.features.volumeProfile).toBe(true);
    expect(pStatus.features.pythonStudio).toBe(true);
    expect(pStatus.features.insiderPulse).toBe(true);
    expect(pStatus.features.cloudAlerts).toBe(true);
    expect(pStatus.limits.maxMultiChartPanes).toBe(8);
    expect(pStatus.limits.maxActiveAlerts).toBe(100);
    expect(pStatus.limits.monthlyAiScans).toBe(200);

    const pEnt = await getEffectiveUserEntitlement(permissiveEnv, {
      userId: 'u-perm-1',
      isAdmin: false,
    });
    expect(pEnt.features.pythonStudio).toBe(true);
    expect(pEnt.features.cloudAlerts).toBe(true);
    expect(pEnt.limits.maxActiveAlerts).toBe(100);

    // Flipping env back to 'enforced' restores every FREE tier lock immediately without DB mutations
    const eStatus = await getUserLicenseStatus(enforcedEnv, {
      userId: 'u-perm-1',
      email: 'perm@example.com',
      isAdmin: false,
      deviceId: 'dev-perm-1',
    });
    expect(eStatus.enforcementMode).toBe('enforced');
    expect(eStatus.features.footprint).toBe(false);
    expect(eStatus.features.pythonStudio).toBe(false);
    expect(eStatus.features.cloudAlerts).toBe(false);
    expect(eStatus.limits.maxMultiChartPanes).toBe(1);
  });
});
