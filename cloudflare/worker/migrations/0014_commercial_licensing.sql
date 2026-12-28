-- Insiderview Commercial Hybrid Licensing Schema (Migration 0014)
-- Bookmap-style Hybrid Model: Account Entitlements + Redeemable Keys + Concurrent Device Leases + Audit Log

CREATE TABLE IF NOT EXISTS user_licenses (
  user_id TEXT PRIMARY KEY,
  tier TEXT NOT NULL DEFAULT 'FREE',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  source TEXT NOT NULL DEFAULT 'DEFAULT',
  max_devices INTEGER NOT NULL DEFAULT 1,
  started_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER,
  last_key_id TEXT,
  notes TEXT,
  updated_at_ms INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_licenses_tier_status
  ON user_licenses(tier, status);

CREATE TABLE IF NOT EXISTS license_keys (
  id TEXT PRIMARY KEY,
  key_hash TEXT UNIQUE NOT NULL,
  key_prefix TEXT NOT NULL,
  tier TEXT NOT NULL,
  duration_days INTEGER,
  max_devices INTEGER,
  status TEXT NOT NULL DEFAULT 'UNUSED',
  batch_label TEXT NOT NULL DEFAULT '',
  issued_by_user_id TEXT,
  issued_by_email TEXT,
  redeemed_by_user_id TEXT,
  redeemed_by_email TEXT,
  redeemed_at_ms INTEGER,
  valid_until_ms INTEGER,
  revoked_at_ms INTEGER,
  revoke_reason TEXT,
  created_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_license_keys_status_created
  ON license_keys(status, created_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_license_keys_batch
  ON license_keys(batch_label, created_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_license_keys_redeemed_user
  ON license_keys(redeemed_by_user_id);

CREATE TABLE IF NOT EXISTS license_device_leases (
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'unknown',
  device_label TEXT NOT NULL DEFAULT '',
  app_version TEXT NOT NULL DEFAULT '',
  first_seen_at_ms INTEGER NOT NULL,
  last_heartbeat_at_ms INTEGER NOT NULL,
  revoked_at_ms INTEGER,
  PRIMARY KEY (user_id, device_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_license_device_leases_user_active
  ON license_device_leases(user_id, revoked_at_ms, last_heartbeat_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_license_device_leases_prune
  ON license_device_leases(revoked_at_ms, last_heartbeat_at_ms);

CREATE TABLE IF NOT EXISTS license_audit_events (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  actor_email TEXT,
  event_type TEXT NOT NULL,
  summary TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_license_audit_user_created
  ON license_audit_events(user_id, created_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_license_audit_type_created
  ON license_audit_events(event_type, created_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_license_audit_created
  ON license_audit_events(created_at_ms);
